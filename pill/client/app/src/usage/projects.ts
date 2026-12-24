/**
 * How the usage screen names a project key, and which keys a share card may
 * show. A key is a project's id, `compartment:<id>` for a compartment's work
 * outside projects, or "" for the workspace's own work outside projects.
 */

/** The key a compartment's work outside projects is kept under. */
export const COMPARTMENT_KEY = "compartment:";

/** Whether a key is a project's own: never a compartment's work outside projects, never the workspace's. */
export function isProjectKey(key: string): boolean {
  return key !== "" && !key.startsWith(COMPARTMENT_KEY);
}

/** Whether a key is a project's id: one no longer there is named as deleted, never by its id. */
function isProjectId(key: string): boolean {
  return /^prj_[0-9A-Za-z]{26}$/.test(key);
}

/**
 * A project key in words: the project's name; a project no longer there as
 * such, never its id; a compartment's work outside projects by the
 * compartment's name; the workspace's own as having no project.
 */
export function projectWords(key: string, projects: ReadonlyArray<{ id: string; name: string }>, compartments: ReadonlyArray<{ id: string; name: string }>): string {
  if (key.startsWith(COMPARTMENT_KEY)) {
    const c = compartments.find((r) => `${COMPARTMENT_KEY}${r.id}` === key)?.name;
    return c ? `${c}, Personal & Home` : "Personal & Home";
  }
  const named = projects.find((p) => p.id === key)?.name;
  if (named) return named;
  if (isProjectId(key)) return "Deleted project";
  return key || "No project";
}
