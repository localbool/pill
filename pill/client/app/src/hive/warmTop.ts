// The first few threads of a list on screen, warmed a moment after it settles (`warm`, sync.ts): under a finger no row is
// ever hovered, and a quick click comes before a hover would have warmed it. So the likeliest next thread is already
// here when it is opened.

import { createEffect, createMemo } from "solid-js";
import { status, warm } from "../sync";

/** How many of a list's first threads are warmed. */
export const WARM_TOP = 5;
/** How long the list stays as it is before they are (ms): moving on through projects warms none on the way. */
export const WARM_TOP_MS = 600;

/** The ids to warm, as one text: the same threads in another order are the same. */
export const topOf = (ids: readonly string[], current: string | null): string => ids.filter((id) => id !== current).slice(0, WARM_TOP).sort().join("\u0001");

/** Runs `fn` when the page has nothing else to do, or soon where it cannot say. */
function whenIdle(fn: () => void): () => void {
  if (typeof requestIdleCallback === "function") {
    const at = requestIdleCallback(fn, { timeout: 2000 });
    return () => cancelIdleCallback(at);
  }
  const at = setTimeout(fn, 1);
  return () => clearTimeout(at);
}

/** Keeps the first threads of `ids` warm as the list comes on screen or changes; `current`, the one on screen, needs none. */
export function useWarmTop(ids: () => readonly string[], current: () => string | null): void {
  // On a memo: the line's status moves many times a second, the list seldom. Never before the copy has caught up: what
  // the first screen needs comes first.
  const top = createMemo(() => (status()?.caughtUp ? topOf(ids(), current()) : ""));
  createEffect(top, (now) => {
    if (!now) return;
    let idle: (() => void) | undefined;
    const settled = setTimeout(() => {
      idle = whenIdle(() => {
        if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
        for (const id of now.split("\u0001")) warm(id);
      });
    }, WARM_TOP_MS);
    return () => {
      clearTimeout(settled);
      idle?.();
    };
  });
}
