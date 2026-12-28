// A task's past threads in words (UNIFIED_SPEC 7.10, Task 3 and Task 4): how a claim ended, the count a list row
// shows, a row's second line and the one name a screen reader says. Pure, so the node tests read it with no page.

import type { ClaimEndReason, PastClaim } from "../model";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/outcomes";

/** How a past thread ended, as its row ends. `stopped` covers a person's stop and the hub's or the system's (U6-T2 R2). */
export const ENDED: Readonly<Record<ClaimEndReason, string>> = {
  get finished() { return t("outcomes.ended.finished"); },
  get stopped() { return t("outcomes.ended.stopped"); },
  get timed_out() { return t("outcomes.ended.timedOut"); },
  get handed_back() { return t("outcomes.ended.handedBack"); },
};

/** Rows the section shows before "Show N more" (ruling 15). */
export const PAST_SHOWN = 5;

/** "1 past thread", "3 past threads": the chip under a pointer, the end of the second line on the phone. */
export function pastWords(n: number): string {
  return t(n === 1 ? "outcomes.past.one" : "outcomes.past.many", { n });
}

/** "Round 3": the hub counts rounds from 0. */
export const roundWords = (round: number): string => t("outcomes.round", { n: Math.max(0, Math.floor(round)) + 1 });

/** "3 h ago" as a sentence carries it: "Just now" starts no sentence here. */
export const agoInLine = (ago: string): string => (ago === "Just now" ? "just now" : ago);

/** A past thread's role in words, or "Agent" when its thread or role is gone (the hub keeps the role empty then). */
export const pastRole = (c: Pick<PastClaim, "role">, cap: (s: string) => string = (s) => s): string => cap(c.role.trim()) || t("outcomes.w.agent");

/** A row's second line: "Round 3, 3 h ago". */
export function pastSecond(c: Pick<PastClaim, "round">, ago: string): string {
  const when = agoInLine(ago);
  return when ? t("outcomes.past.line", { round: roundWords(c.round), when }) : roundWords(c.round);
}

/** A row read as one name: "Builder, Round 3, 3 h ago. Handed back. Open this thread". */
export function pastLabel(c: PastClaim, ago: string, cap?: (s: string) => string): string {
  return t("outcomes.past.label", { role: pastRole(c, cap), second: pastSecond(c, ago), ended: ENDED[c.ended_how] });
}
