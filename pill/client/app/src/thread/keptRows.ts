// Rows read past the watch that brought them, for the thread pane and the composer: a row as the copy holds it now, and
// the rows a draft's references named. Nothing drawn, and nothing of a turn's blocks: the composer is on every screen.

import type { Row } from "@pill/sync";
import { the } from "../sync";

/**
 * A row the copy holds now, read as `the().row` reads it: none before the app has a line. Only for a row some view
 * watches already, or as the fallback while a watched one comes: it is never read again when the row comes.
 */
export function peek(kind: string, id: string): Row | null | undefined {
  try {
    return the().row(kind, id);
  } catch {
    return undefined;
  }
}

/** The most rows `keptRows` holds for one key: past it, the longest unseen goes first. */
export const KEPT_ROWS_MOST = 64;

/**
 * Rows kept for one key (a composer's draft) past the watch that brought them: a send clears the draft's references
 * at once, and the rows they named (no longer watched) are still read when a refusal of them comes back. `take` adds
 * what the watch holds now, and lets everything go when the key changes; at most `most` are kept.
 */
export function keptRows(most = KEPT_ROWS_MOST) {
  let key: string | null = null;
  const rows = new Map<string, Row>();
  return {
    take(k: string, got: Iterable<readonly [string, Row]>): void {
      if (k !== key) {
        key = k;
        rows.clear();
      }
      for (const [id, r] of got) {
        rows.delete(id);
        rows.set(id, r);
        if (rows.size > most) rows.delete(rows.keys().next().value!);
      }
    },
    get: (id: string): Row | undefined => rows.get(id),
    get size(): number {
      return rows.size;
    },
  };
}
