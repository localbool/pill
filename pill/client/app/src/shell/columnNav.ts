// Which top-level nav rows belong in the sidebar column (UNIFIED_SPEC 4.2):
// - Desktop & iPad (`phone = false`): keeps the scope's standard nav rows in the column.
// - Phone (`phone = true`): Inbox lives in the bottom dock (scoped to Home or the active project) and Home's
//   Overview, Assistant, Routines, Files and Usage live in the More sheet, so none of them are duplicated in the
//   column: Home keeps no built-in row. Inside a project on a phone, only the project's own destinations, which
//   neither the dock nor More has (Overview, Routines, Wiki, Roles), remain in the column.
// - `hasPinned`: pinned Views and Deliverables live inside the same list, so it renders whenever any are pinned,
//   even on phone Home where no built-in row remains.

export interface ColumnNavState {
  list: boolean;
  /** A project's own page, which a phone opens from its list (a desktop shows it beside the list). Home's is in More. */
  overview: boolean;
  inbox: boolean;
  assistant: boolean;
  routines: boolean;
  wiki: boolean;
  roles: boolean;
  files: boolean;
  usage: boolean;
}

export function columnNavShown(phone: boolean, hasProject: boolean, hasPinned = false): ColumnNavState {
  const desktop = !phone;
  const overview = phone && hasProject;
  const inbox = desktop;
  const assistant = desktop && !hasProject;
  const routines = desktop || hasProject;
  const wiki = hasProject;
  const roles = hasProject;
  const files = desktop && !hasProject;
  const usage = desktop && !hasProject;
  const list = overview || inbox || assistant || routines || wiki || roles || files || usage || hasPinned;
  return { list, overview, inbox, assistant, routines, wiki, roles, files, usage };
}

/**
 * Whether Home's column holds the assistant's In-app chat (`<assistant_name>`, right under Home's title): at Home, on every
 * frame, once the member has an In-app channel that is on: one card, above the list (and on a phone, above its pins).
 */
export function inAppRowShown(hasProject: boolean, hasInApp: boolean): boolean {
  return !hasProject && hasInApp;
}
