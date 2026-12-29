// Rows read outside the screen that shows them, one subscription kept for the app's life, and a page's title by its row.
// No page here, so what reads them (a thread's integration cards, the sidebar) brings no Settings with it.

import { createRoot, runWithOwner } from "solid-js";
import "../i18n/catalogs/en/fleet";
import { t } from "../i18n/t";

/**
 * Rows the shell reads outside an area (a page's title, what the area says on the list): one subscription made the
 * first time it is asked for and kept for the app's life, so a title never stands on what an area read while it was
 * open (P1-1: a connection or a node added while its area was closed is found, never "Nothing at this address").
 */
export function shared<T>(make: () => T): () => T {
  let made: { value: T } | null = null;
  // Owned by no one: the first ask comes from a computation (a title, a list row), and a root made inside it would be
  // that computation's child, disposed when it next runs, its rows then frozen (Solid 2.0). Detached, it lives on.
  return () => (made ??= { value: runWithOwner(null, () => createRoot(() => make())) }).value;
}

/** The title of an address that names nothing. A page compares its own with it, so it is said here alone. */
export const notFound = (): string => t("fleet.shared.notFound");

/**
 * A page's title by a row's id: its name while the rows say it, the area's own word while they are being read, and
 * "Not found" only once they are read and it is not among them.
 */
export function titleOf(rows: Array<{ id?: unknown; name?: unknown }>, loaded: boolean, id: string, loading: string, name: (row: { id?: unknown; name?: unknown }) => string): string {
  const row = rows.find((r) => String(r.id ?? "") === id);
  if (row) return name(row);
  return loaded ? notFound() : loading;
}
