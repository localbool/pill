// The last open ask of an Inbox has gone by the member's own hand: that Inbox says All clear once, for as long as it is
// looked at. One that empties by itself (its asker took it back, another device answered it), or that is opened empty,
// says what it always did: nothing was cleared here.

import { createEffect, createSignal } from "solid-js";
import { REVIEW, plays } from "../kit/pieces";
import { byHand } from "./byHand";
import { isReviewQueueCompleted } from "./reviewQueue";

/** How long after the last ask is left, or answered on its row, its Inbox seen empty still answers that. */
export const CLEARED_MS = 4000;

let last: { project: string | null; at: number } | null = null;
/** An ask left for the list of `project`'s Inbox with nothing after it; `waiting`: how many others still wait there. */
export function leftAsk(project: string | null, waiting: number, at = performance.now()): void {
  last = waiting === 0 ? { project, at } : null;
}
/** Whether the Inbox of `project` was emptied by the ask just left. */
export function wasLast(project: string | null, at = performance.now()): boolean {
  return !!last && last.project === project && at - last.at <= CLEARED_MS;
}

/** An ask that waits in the Inbox, or an access request (`thread` none): what it is let go of by. */
export interface Waits {
  id: string;
  thread?: string | null;
}
/** Whether those that waited to the last (`was`) all left by this member's hand: answered, dismissed, or snoozed. */
export const clearedByHand = (was: readonly Waits[], at?: number): boolean => was.length > 0 && was.every((w) => byHand([w.id, w.thread], at));

/**
 * Whether this Inbox says All clear now. `waiting`: what waits in it. Over as soon as something comes, or the Inbox is
 * left. A review build asks for it with nothing cleared (`showAllClear`).
 */
export function useAllClear(project: string | null, waiting: () => readonly Waits[]): () => boolean {
  const [on, setOn] = createSignal(false, { ownedWrite: true });
  createEffect(waiting, (now, was) => {
    if (now.length > 0) return void setOn(false);
    if (was?.length === 0) return;
    // A Quick review says it itself, with what was done in it (`ReviewQueueComplete`).
    if (plays("handoff") && !isReviewQueueCompleted() && (was ? clearedByHand(was) : wasLast(project))) setOn(true);
    last = null;
  });
  return () => on() || (REVIEW && sample());
}
const [sample, setSample] = createSignal(false, { ownedWrite: true });
export const showAllClear = (on: boolean): void => void setSample(on);
