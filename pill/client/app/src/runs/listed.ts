// Which routines the Routines screen lists. Alone here, with no words: the sidebar's count is on the first screen.

import type { Row } from "@pill/sync";

const s = (v: unknown): string => (typeof v === "string" ? v : "");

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
