// The notes on a page's elements the hub refused once their box had gone, kept for the page's view
// (`viz/HtmlView.tsx`) to open again, the first refused first. A plain module of its own, so the order is held by a
// unit test (page-kind-render.test.mjs) without a page drawn.

import { createSignal } from "solid-js";
import type { Picked } from "./view";

/**
 * A note on a page's element the hub refused once its box had gone: the element, its words, why, and the ask it was
 * written for (none for a view of the page read for no ask).
 */
export type RefusedPageNote = { picked: Picked; text: string; voice: boolean; why: string; ask?: string };

/**
 * The notes on a page's elements the hub refused once their box had gone (another element picked, the box cancelled,
 * another version on screen, the view gone), by page, the first refused first: their words are kept, and the page's
 * view opens its box again with each in turn, and why, whenever it is drawn where notes go on that page and no other
 * box or Pick is open. As the view comes free the first kept opens, whichever ask it was written for; while it stays
 * free, one kept since opens only in a view of the ask it was written for (a view of another ask leaves it kept), as
 * `asks/PageReview.tsx` keeps its own. A second refused never takes the first one's place.
 */
const refusedPageNotes = new Map<string, RefusedPageNote[]>();
const [rev, setRev] = createSignal(0, { ownedWrite: true });
/**
 * Bumped as a refused note is kept, so a view of its page drawn now looks again: free, it opens one kept for its own
 * ask at once (one kept for another ask is left kept); busy, the first kept opens once its box is free again.
 */
export const refusedPageRev = rev;

/** Keeps `note`, refused on `page` once its box had gone, after any kept before it. */
export function keepRefusedPageNote(page: string, note: RefusedPageNote): void {
  const list = refusedPageNotes.get(page);
  if (list) list.push(note);
  else refusedPageNotes.set(page, [note]);
  setRev((n) => n + 1);
}

/**
 * Whether a note is kept for `page` (read with `refusedPageRev`, so a look is taken again as one is kept). A page's
 * whole-deliverable box (`asks/PageReview.tsx`) waits on it: as both come free at once, the view's opens first, never
 * two boxes at once.
 */
export function hasRefusedPageNote(page: string): boolean {
  return refusedPageNotes.has(page);
}

/**
 * The first note kept for `page`, taken off its list: none while there is none. With `ask`, the first kept for that ask
 * only (`{ ask: undefined }`: one kept with none), the others left in their places.
 */
export function takeRefusedPageNote(page: string, only?: { ask: string | undefined }): RefusedPageNote | undefined {
  const list = refusedPageNotes.get(page);
  if (!list) return undefined;
  const at = only ? list.findIndex((n) => n.ask === only.ask) : 0;
  if (at < 0) return undefined;
  const [r] = list.splice(at, 1);
  if (!list.length) refusedPageNotes.delete(page);
  return r;
}
