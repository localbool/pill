// The task open beside an outcome's list (or over it, on a phone): the row its panel draws.
//
// An owed task is held on the device; a closed or dropped one is not, and comes instead with the outcome's closed
// list, asked for again once a task stops being owed. Between the two the task is in neither: the device has let it
// go and the answer is not back yet. Drawn from that gap the panel would go and come back, taking a menu open in it.
// So the row it had stays until an ask sent after the task left is answered: the closed list then has its new row,
// or the task is truly gone and so is the panel.

import type { Row } from "@pill/sync";

/** The opened task's row, and the asks already sent when it left the device (`-1` while it is held or listed). */
export interface ShownTask {
  id: string;
  row: Row;
  since: number;
}

/**
 * The row to draw for the opened task `id`, from what was drawn before (`prev`), the device's row (`held`) and the
 * closed list (`gone`). `sent` counts the asks for the closed list so far; `answered` is the newest one answered (asks
 * are counted from 1, so 0 is none).
 */
export function shownTask(
  prev: ShownTask | undefined,
  id: string | null | undefined,
  held: Row | null | undefined,
  gone: readonly Row[],
  sent: number,
  answered: number,
): ShownTask | undefined {
  if (!id) return undefined;
  // The device's row only when it is this task's: it follows a newly opened task a beat late, still the last one's.
  const own = held && held.id === id ? held : undefined;
  const row = own ?? gone.find((i) => i.id === id);
  if (row) return { id, row, since: -1 };
  // Never one task's row for another, and nothing to keep for a task never drawn.
  if (prev?.id !== id) return undefined;
  const since = prev.since < 0 ? sent : prev.since;
  return answered > since ? undefined : { id, row: prev.row, since };
}

/**
 * The asks for an outcome's closed list: what the last one was sent for (`key`: the line, the project and the owed
 * tasks; `keep`: the keeping it was sent for, `-1` for none), how many were sent and the newest whose answer was applied.
 */
export interface ClosedAsks {
  key: string;
  keep: number;
  sent: number;
  applied: number;
}

export function closedAsks(): ClosedAsks {
  return { key: "", keep: -1, sent: 0, applied: 0 };
}

/**
 * Whether to ask for the closed list again: the number of the ask to send, or 0 for none. Asked when a line opens (to
 * the hub, at first or again: `line` is `link()`, and one asked before it opened came back refused), when the project
 * changes, when the owed tasks change as a set (a close and a file in one batch; never a change to a task's fields),
 * and once each time the open task's panel starts keeping its row (`keep`, its `since`; `-1` while it keeps none), so
 * the keeping always ends. With no project nothing is asked and nothing recorded.
 */
export function askClosed(asks: ClosedAsks, line: number, project: string | null | undefined, owed: readonly string[], keep: number): number {
  if (!project) return 0;
  if (keep < 0) asks.keep = -1;
  const key = `${line} ${project} ${[...owed].sort().join(",")}`;
  const keepNew = keep >= 0 && keep !== asks.keep;
  if (key === asks.key && !keepNew) return 0;
  asks.key = key;
  if (keep >= 0) asks.keep = keep;
  return ++asks.sent;
}

/** Whether the answer to ask `n` is to be applied: only when it is newer than every answer applied before it. */
export function applyClosed(asks: ClosedAsks, n: number): boolean {
  if (n <= asks.applied) return false;
  asks.applied = n;
  return true;
}
