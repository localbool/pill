// The project's decisions (HM-5 Decision Ledger) as the web client reads them: what its conversations settled, apart
// from its rules. No screen of their own: they feed a Discussion's provenance chips.

/** The read of a project's decisions, newest first. */
export function decisionSpec(project: string | null | undefined) {
  return project ? { kind: "decision", where: { project }, order: [{ field: "at", desc: true }, { field: "created_rev", desc: true }] } : null;
}
