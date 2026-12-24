// The outcomes a picker offers (the reference picker, a task's "Move to", a routine's outcome): the open ones first,
// then those put off for later, each kept in the order it came in (rank, then age); a settled one never.

/** The open outcomes, then the later ones, in the order given; nothing settled or dropped. */
export function pickableOutcomes<T extends { state?: unknown }>(rows: readonly T[]): T[] {
  return [...rows.filter((o) => o.state === "open"), ...rows.filter((o) => o.state === "later")];
}

/** Where a picked outcome is, said beside it: its project's name, and "Later" for one put off. */
export function outcomeWhere(project: string, state: unknown): string {
  return state === "later" ? [project, "Later"].filter(Boolean).join(" · ") : project;
}

/** An outcome's name in a picker's list, with a quiet "Later" for one put off: moving work there parks it. */
export function outcomeLabel(title: string, state: unknown): string {
  return state === "later" ? `${title} · Later` : title;
}
