// Whether a card's crop has come near the screen, so an inline file is only opened (its record read, its address minted,
// a video's metadata fetched) once a person is about to see it. A long Inbox or thread of video cards otherwise opens
// every file at once.

import { createEffect, createSignal, untrack } from "solid-js";

/** How far ahead of the screen a crop counts as near: about two cards. */
export const NEAR_MARGIN = "300px";

type Observer = typeof IntersectionObserver;

/**
 * True once `target` has been within `margin` of the screen (or of a scroller that holds it), and true from then on.
 * True at once where there is no `IntersectionObserver` (a test, a server render), so nothing waits there.
 */
export function useNearViewport(target: () => Element | null | undefined, margin: string = NEAR_MARGIN): () => boolean {
  const IO = (globalThis as { IntersectionObserver?: Observer }).IntersectionObserver;
  const [near, setNear] = createSignal(!IO, { ownedWrite: true });
  if (!IO) return near;
  createEffect(target, (el) => {
    if (!el || untrack(near)) return;
    // `scrollMargin` grows a scroller's clip the same way (the Inbox's list scrolls inside the page); a browser without
    // it leaves it out and counts from the edge of what is shown.
    const io = new IO(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        setNear(true);
        io.disconnect();
      },
      { rootMargin: margin, scrollMargin: margin } as IntersectionObserverInit,
    );
    io.observe(el);
    return () => io.disconnect();
  });
  return near;
}
