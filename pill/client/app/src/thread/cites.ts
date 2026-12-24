// The passages quoted for each draft and not yet in its words: added from a
// selection in a thread or a deliverable read beside it. The draft's composer
// puts each into its words as a quote chip at the caret, on its own line, and
// takes it off this list (`Composer.tsx`); one quoted while that composer is not
// drawn waits here, kept on the device (`drafts.ts`), until it is.

import { citesOf, keepCites } from "../drafts";
import { citationId } from "../dictation/cite";
import type { Citation } from "../dictation/cite";

/** A draft's citations, as kept; read in a tracked scope, it follows every change. */
export function citesFor(key: string): Citation[] {
  return citesOf<Citation>(key);
}

export function addCite(key: string, excerpt: string, comment: string): void {
  keepCites(key, [...citesFor(key), { id: citationId(), excerpt, comment }]);
}

export function dropCite(key: string, id: string): void {
  keepCites(key, citesFor(key).filter((c) => c.id !== id));
}

export function clearCites(key: string): void {
  keepCites(key, []);
}

/** A refused message's citations, back in its draft ahead of any added since. */
export function restoreCites(key: string, cites: Citation[]): void {
  const now = citesFor(key);
  keepCites(key, [...cites.filter((c) => !now.some((n) => n.id === c.id)), ...now]);
}
