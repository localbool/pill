// Where a new thread may start (`NewTargetPicker.tsx`), as rules the tests can read: Home, then every open project in
// its order, narrowed by a search on any part of a name.

import { t, tIn } from "../i18n/t";

const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));

/** One place a new thread may start in: Home (`id: null`) or an open project. */
export interface StartPlace {
  id: string | null;
  name: string;
  icon?: unknown;
}

/** The places offered, Home first, then the open projects in their order; narrowed by a search (any part of a name). */
export function startPlaces(projects: ReadonlyArray<{ id?: unknown; name?: unknown; icon?: unknown; state?: unknown }>, query: string): StartPlace[] {
  const q = query.trim().toLowerCase();
  const all: StartPlace[] = [{ id: null, name: t("common.home") }, ...projects.filter((p) => str(p.state) !== "archived" && str(p.id)).map((p) => ({ id: str(p.id), name: str(p.name) || t("common.project"), icon: p.icon }))];
  // Home is found by its English name in any language.
  const named = (p: StartPlace) => (p.id === null ? `${p.name}\n${tIn("en", "common.home")}` : p.name).toLowerCase();
  return q ? all.filter((p) => named(p).includes(q)) : all;
}
