// Which Inbox is shown (all of it, Home's own, a project's), and what the Inbox's scope picker lists
// (`InboxScopePicker.tsx`), as rules the tests can read: All first, then Home (no project: always there, so it never
// moves), then the open projects with asks waiting (most first, the projects' own order breaking a tie), then the rest
// in their own order; narrowed by a search on any part of a name. The counts are the Inbox's own (`shell/inbox.ts`, `inboxCounts`): open
// asks the member answers, never one of a snoozed or settled thread (the model keeps those apart, `asksAway`), one
// held for Hive or one from a channel's thread; open integration access requests counted with them. One number for
// the Dock, the sidebar and this list.
// Pure: the picker hands it the model's projects, in their order (`rank`, then `created_rev`), and the counts.

import type { Place } from "../route";
import type { InboxCounts } from "../shell/inbox";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/inbox";

const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));

/** Home's own Inbox: what belongs to no project. Never a project's id (those are `prj_…`). */
export const HOME_SCOPE = "home";
/** An Inbox: every place's (`null`), Home's own (`HOME_SCOPE`), or a project's by its id. */
export type InboxScopeId = string | null;

export const isHomeScope = (scope: string | null | undefined): boolean => scope === HOME_SCOPE;

/** The Inbox a place shows: a project's, Home's own (`#/inbox/home`), else every place's. */
export function inboxScopeOf(p: Place): InboxScopeId {
  return p.project || (p.screen.kind === "needs" && p.screen.home ? HOME_SCOPE : null);
}

/** Where an Inbox is, or what is open in it: an ask, a notice, its History. */
export function inboxPlace(scope: InboxScopeId, open: { ask?: string; notice?: string; history?: boolean } = {}): Place {
  if (isHomeScope(scope)) return { project: null, screen: { kind: "needs", home: true, ...open } };
  return { project: scope || null, screen: { kind: "needs", ...open } };
}

/** Whether what is filed under `project` (`""`: Home, no project) is listed in an Inbox. */
export function matchesInboxScope(project: string | null | undefined, scope: string | null | undefined): boolean {
  if (!scope) return true;
  return isHomeScope(scope) ? !project : project === scope;
}

/** One scope the Inbox can show: All (`id: null`), Home (`HOME_SCOPE`) or a project, with the asks waiting in it. */
export interface ScopeOption {
  id: string | null;
  name: string;
  icon?: unknown;
  asks: number;
}

/** The list as the picker draws it, and the same rows flat in the keyboard's order. */
export interface InboxScope {
  /** All, unless a search leaves it out. */
  all: ScopeOption | null;
  /** Home, with or without asks, unless a search leaves it out. */
  home: ScopeOption | null;
  /** Open projects with asks waiting: most first, then the projects' own order. */
  withAsks: ScopeOption[];
  /** Open projects with none: the projects' own order. */
  withoutAsks: ScopeOption[];
  /** All, Home, then `withAsks`, then `withoutAsks`. */
  options: ScopeOption[];
}

type ProjectLike = { id?: unknown; name?: unknown; icon?: unknown; state?: unknown };

const nameOf = (p: ProjectLike) => str(p.name) || t("inbox.w.project");

/** The scopes offered, narrowed by a search (any part of a name, All's and Home's too). Archived projects are never listed. */
export function inboxScope(projects: ReadonlyArray<ProjectLike>, counts: InboxCounts, query = ""): InboxScope {
  const q = query.trim().toLowerCase();
  const hit = (name: string) => !q || name.toLowerCase().includes(q);
  const all: ScopeOption | null = hit(t("inbox.all")) ? { id: null, name: t("inbox.all"), asks: counts.total } : null;
  const home: ScopeOption | null = hit(t("inbox.home")) ? { id: HOME_SCOPE, name: t("inbox.home"), asks: counts.by.get("") ?? 0 } : null;
  const open = projects
    .filter((p) => str(p.state) !== "archived" && str(p.id))
    .map((p, index) => ({ index, o: { id: str(p.id), name: nameOf(p), icon: p.icon, asks: counts.by.get(str(p.id)) ?? 0 } as ScopeOption }))
    .filter((x) => hit(x.o.name));
  const withAsks = open
    .filter((x) => x.o.asks > 0)
    .sort((a, b) => b.o.asks - a.o.asks || a.index - b.index)
    .map((x) => x.o);
  const withoutAsks = open.filter((x) => x.o.asks === 0).map((x) => x.o);
  return { all, home, withAsks, withoutAsks, options: [...(all ? [all] : []), ...(home ? [home] : []), ...withAsks, ...withoutAsks] };
}

/**
 * The scope in force, for the picker's pill: All, Home, or the project by its name and icon, an archived one too (an
 * Inbox reached by its address still says whose it is). A project the device does not hold yet reads as "Project".
 */
export function scopeHere(projects: ReadonlyArray<ProjectLike>, counts: InboxCounts, id: string | null): ScopeOption {
  if (!id) return { id: null, name: t("inbox.all"), asks: counts.total };
  if (isHomeScope(id)) return { id, name: t("inbox.home"), asks: counts.by.get("") ?? 0 };
  const p = projects.find((x) => str(x.id) === id);
  return { id, name: p ? nameOf(p) : t("inbox.w.project"), icon: p?.icon, asks: counts.by.get(id) ?? 0 };
}

/** What a screen reader hears after a scope's name: its asks, as a count. */
export const asksSaid = (n: number) => (n === 1 ? t("inbox.scope.ask1") : t("inbox.scope.asks", { n }));
