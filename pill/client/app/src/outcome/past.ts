// A task's past threads in words (UNIFIED_SPEC 7.10, Task 3 and Task 4): how a claim ended, the count a list row
// shows, a row's second line and the one name a screen reader says. Pure, so the node tests read it with no page.

import type { ClaimEndReason, PastClaim } from "../model";

/** How a past thread ended, as its row ends. `stopped` covers a person's stop and the hub's or the system's (U6-T2 R2). */
export const ENDED: Readonly<Record<ClaimEndReason, string>> = {
  finished: "Finished",
  stopped: "Stopped",
  timed_out: "Ran out of time",
  handed_back: "Handed back",
};

/** Rows the section shows before "Show N more" (ruling 15). */
export const PAST_SHOWN = 5;

/** "1 past thread", "3 past threads": the chip under a pointer, the end of the second line on the phone. */
export function pastWords(n: number): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? "past thread" : "past threads"}`;
}

/** "Round 3": the hub counts rounds from 0. */
export const roundWords = (round: number): string => `Round ${Math.max(0, Math.floor(round)) + 1}`;

/** "3 h ago" as a sentence carries it: "Just now" starts no sentence here. */
export const agoInLine = (ago: string): string => (ago === "Just now" ? "just now" : ago);

/** A past thread's role in words, or "Agent" when its thread or role is gone (the hub keeps the role empty then). */
export const pastRole = (c: Pick<PastClaim, "role">, cap: (s: string) => string = (s) => s): string => cap(c.role.trim()) || "Agent";

/** A row's second line: "Round 3, 3 h ago". */
export function pastSecond(c: Pick<PastClaim, "round">, ago: string): string {
  const when = agoInLine(ago);
  return when ? `${roundWords(c.round)}, ${when}` : roundWords(c.round);
}

/** A row read as one name: "Builder, Round 3, 3 h ago. Handed back. Open this thread". */
export function pastLabel(c: PastClaim, ago: string, cap?: (s: string) => string): string {
  return `${pastRole(c, cap)}, ${pastSecond(c, ago)}. ${ENDED[c.ended_how]}. Open this thread`;
}
