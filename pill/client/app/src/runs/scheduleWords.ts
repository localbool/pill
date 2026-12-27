// When a routine runs, in words, and whether the Routines screen lists it. Alone here: the sidebar's count and a chip's
// hover card read these, and none of the routine form (`target.ts`).

import type { Row } from "@pill/sync";

const s = (v: unknown): string => (typeof v === "string" ? v : "");

/**
 * When a routine runs, in words: the routines' page, the board and an entity's hover card all write it so (the hub's
 * `entity_detail::schedule` writes the same words).
 */
export function scheduleWords(when: unknown): string {
  const w = (when ?? {}) as Row;
  const MIN = 60_000;
  if (w.kind === "every") {
    const ms = Number(w.interval) || 0;
    if (ms > 0 && ms % (24 * 60 * MIN) === 0) return ms === 24 * 60 * MIN ? "Every day" : `Every ${ms / (24 * 60 * MIN)} days`;
    if (ms > 0 && ms % (60 * MIN) === 0) return ms === 60 * MIN ? "Every hour" : `Every ${ms / (60 * MIN)} h`;
    return `Every ${Math.round(ms / MIN)} min`;
  }
  if (w.kind === "at") {
    const at = (w.at ?? {}) as Row;
    const times = ((at.times as number[] | undefined) ?? []).map(clockText).join(", ");
    const days = (at.days as string[] | undefined) ?? [];
    return days.length ? `${days.map((d) => d.charAt(0).toUpperCase() + d.slice(1, 3)).join(", ")} at ${times}` : `Daily at ${times}`;
  }
  if (w.kind === "on") return `On ${typeof w.event === "string" ? w.event : ""}`;
  return "By hand";
}

/** `HH:MM` for minutes after midnight (`target.ts` reads it back). */
export function clockText(m: number): string {
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/**
 * Whether the Routines screen lists a routine, for the place shown (`project`, or Home's null): every one but a
 * proposal; at Home, only the routines outside projects. The sidebar's count and the screen's title count both read
 * it, so the two always say the same number.
 */
export function listedRoutine(r: Row, project: string | null): boolean {
  if (r.state === "proposed") return false;
  if (project) return s((r.scope as Row | undefined)?.project) === project;
  const scope = (r.scope ?? {}) as Row;
  return !s(scope.project) && scope.kind !== "project";
}
