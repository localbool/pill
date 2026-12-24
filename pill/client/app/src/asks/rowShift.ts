// A row's one-press answer, guarded as the Inbox's tick is: never a row that just moved under the pointer (an ask above
// it answered and gone, a new one landed, its button saying another answer), never one whose answer is on its way.
// Shared by every list that answers asks from its rows outside the Inbox: the Menu Bar popover (`tray/TrayPopover.tsx`)
// and an overview's Waiting on you (`glance/Glance.tsx`). The Inbox measures its own rows' places (`NeedsYou.tsx`).

import { pressCounts } from "./focusQueue";

/** What a row shows where its press is: its place in the list and its button's words. */
export function rowSignature(index: number, label: string): string {
  return `${index}\u0001${label}`;
}

/**
 * The guard keys (`row:<ask>`) of the rows that moved: new, at another place, or saying another answer. Every row
 * shown the first time counts as moved, so a list never takes a press on rows it has just drawn.
 */
export function shiftedRows(before: ReadonlyMap<string, string> | null, now: ReadonlyMap<string, string>): string[] {
  return [...now].filter(([id, sig]) => !before || before.get(id) !== sig).map(([id]) => `row:${id}`);
}

/**
 * Whether a press on a row's answer, begun at `at` (`clickStart`), may answer it: not while its answer is on its way
 * (`inFlight`), and only when the row had stood where it is, saying what it says, for a moment (`pressCounts`).
 */
export function rowPressGoes(id: string, at: number, inFlight: ReadonlySet<string>): boolean {
  return !inFlight.has(id) && pressCounts(`row:${id}`, at);
}
