// Moving a queued message in line (the composer's queued strip). The strip draws only what still waits: the thread's
// queue less what it already draws as sent, or the transcript already has (`Composer.queued`). A move is said to the
// hub as a place in the whole queue (`thread.queued_move`'s `to`, after the hub takes the message out), so the place
// the member picked among the rows they see is worked out against the whole queue, the hidden rows keeping theirs.

/** Where a row dragged from `from` lands among `count` rows, its top `top` px down the list, rows `height` px tall. */
export function slotAt(top: number, height: number, count: number): number {
  if (count <= 1 || !(height > 0)) return 0;
  const at = Math.round(top / height);
  return Math.max(0, Math.min(count - 1, Number.isFinite(at) ? at : 0));
}

/** The row's top, kept within the list: from the first row's place to the last's. */
export function clampTop(top: number, height: number, count: number): number {
  return Math.max(0, Math.min(Math.max(0, count - 1) * height, Number.isFinite(top) ? top : 0));
}

/** The shown order with `id` taken out and put back at `to` (a place among the shown rows). */
export function reorder(shown: readonly string[], id: string, to: number): string[] {
  const at = shown.indexOf(id);
  if (at < 0) return [...shown];
  const rest = shown.filter((x) => x !== id);
  rest.splice(Math.max(0, Math.min(to, rest.length)), 0, id);
  return rest;
}

/**
 * The `to` the hub is told for `id` moved to `to` among the `shown` rows, the whole queue being `all`: the place, in
 * the whole queue with `id` taken out, of the shown row it will then follow, plus one; or of the one it will then lead
 * (it goes first among the shown). Null when nothing moves: a row not shown, one alone, or put back where it was.
 */
export function hubPlace(all: readonly string[], shown: readonly string[], id: string, to: number): number | null {
  const from = shown.indexOf(id);
  if (from < 0 || !all.includes(id) || shown.length < 2) return null;
  const next = reorder(shown, id, to);
  const at = next.indexOf(id);
  if (at === from) return null;
  const rest = all.filter((x) => x !== id);
  if (at > 0) {
    const before = rest.indexOf(next[at - 1]!);
    if (before >= 0) return before + 1;
  }
  const after = rest.indexOf(next[at + 1] ?? "");
  return after >= 0 ? after : null;
}

/** The place a keyboard step (`-1` up, `1` down) takes the row at `from` to among `count`, or null at either end. */
export function stepTo(from: number, step: -1 | 1, count: number): number | null {
  const to = from + step;
  return from < 0 || to < 0 || to >= count ? null : to;
}

/** A queued message the hub does not hold yet (the device's own copy, `local`), or one being edited: not moved. */
export function movable(row: { id?: unknown; local?: unknown }, editing: string | null): boolean {
  return row.local !== true && typeof row.id === "string" && row.id !== "" && row.id !== editing;
}
