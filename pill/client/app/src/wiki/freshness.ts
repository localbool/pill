// How far a wiki page can be trusted, as the record works it out. Alone here: the sidebar counts the pages that want a
// look with it, and needs none of the wiki's words (`words.ts`).

const DAY = 24 * 60 * 60 * 1000;
/** Unverified this long, a page is aging; twice as long, stale. */
export const AGING_AFTER = 7 * DAY;
export const STALE_AFTER = 14 * DAY;

export type Freshness = "fresh" | "aging" | "stale" | "needs_review";

/** The fields freshness is worked out from. */
export interface Dated {
  needs_review?: unknown;
  stale_reason?: unknown;
  verified_at?: unknown;
}

/** How far a page can be trusted at `now`, as the record works it out. */
export function freshness(p: Dated, now: number): Freshness {
  if (p.needs_review === true) return "needs_review";
  const unverified = now - Number(p.verified_at ?? 0);
  if ((typeof p.stale_reason === "string" && p.stale_reason !== "") || unverified > STALE_AFTER) return "stale";
  if (unverified > AGING_AFTER) return "aging";
  return "fresh";
}

/** Whether a page wants someone to look at it: stale, or a path it watches was touched. */
export const wantsLook = (f: Freshness): boolean => f === "stale" || f === "needs_review";
