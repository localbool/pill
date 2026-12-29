// One ask expanded (waves/active #75715): the ask alone in the full column with the keys of a Quick review, and none of
// its queue. Opened from the Inbox's reading pane (`fromSplit`: it goes back beside the list) or from its card in a
// thread. Kept outside the view, so the frame (`App.tsx`) can leave the list out of sight while the same view stays
// mounted: what is picked, typed and scrolled on the ask lives through both ways.

import { createSignal } from "solid-js";

type Expanded = { id: string; fromSplit: boolean };

const [expanded, setExpanded] = createSignal<Expanded | null>(null, { ownedWrite: true });

/** The ask expanded now, or null. */
export const expandedAskId = (): string | null => expanded()?.id ?? null;
export const isAskExpanded = (id: string | null | undefined): boolean => !!id && expanded()?.id === id;
/** It was expanded from beside the Inbox's list, and goes back there. */
export const expandedFromSplit = (): boolean => expanded()?.fromSplit === true;

export function expandAsk(id: string, how: { fromSplit: boolean }): void {
  if (id) setExpanded({ id, fromSplit: how.fromSplit });
}

export function collapseExpandedAsk(): void {
  setExpanded(null);
}

// For the tests only.
if ((globalThis as { __PILL_TEST__?: boolean }).__PILL_TEST__) {
  (globalThis as { __pillAskExpand?: unknown }).__pillAskExpand = { expandedAskId, isAskExpanded, expandedFromSplit, expandAsk, collapseExpandedAsk };
}
