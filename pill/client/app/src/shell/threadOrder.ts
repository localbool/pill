// A list of threads in the member's own order: pinned ones first, each group put in order by the member alone. Their
// own new message in an unpinned one puts it on top of the rest; an agent's message or a turn never moves one. When
// each last took a turn is said beside it, short. The pure part of the sidebar's and Home's thread lists.

import type { Row } from "@pill/sync";
import "../i18n/catalogs/en/shell";
import { localeNow } from "../i18n/current";
import { t } from "../i18n/t";
import { dayWords, timeWords } from "../i18n/timeWords";
import { plainMarkdownTitle } from "../kit/plainMarkdown";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * A thread's name as its head, its row and a list of threads draw it: its title in plain words (an agent may title one in
 * markdown), as every toast names it. Renaming it still edits the title as written.
 */
export const threadTitle = (title: unknown): string => {
  const raw = typeof title === "string" ? title.trim() : "";
  return plainMarkdownTitle(raw) || raw || t("common.untitledThread");
};

/**
 * When a thread last took a turn: its last turn's end, else its last line. 0 when it never spoke. Reads a whole row
 * (`last_turn.at` nested) or a picked one (`"last_turn.at"` keyed by its dotted path).
 */
export function lastTurnAt(row: Row): number {
  return Number(row["last_turn.at"] ?? (row.last_turn as Row | null | undefined)?.at ?? 0) || Number(row.last_at ?? 0);
}

/**
 * How long ago, short enough to scan down a list: `now`, `5m`, `3h`, `2d`, `3w`, `4mo`, `1y`; always whole units past,
 * never rounded up. The app's one short clock: the iOS and Android widgets port it, held to it by the vectors in
 * `mobile/test-vectors/widget-vectors.json`.
 */
export function shortAgo(at: number | null | undefined, nowMs = Date.now()): string {
  if (!at || at <= 0) return "";
  const ms = Math.max(0, nowMs - at);
  if (ms < MINUTE) return t("shell.ago.now");
  if (ms < HOUR) return t("shell.ago.minutes", { n: String(Math.floor(ms / MINUTE)) });
  if (ms < DAY) return t("shell.ago.hours", { n: String(Math.floor(ms / HOUR)) });
  if (ms < 7 * DAY) return t("shell.ago.days", { n: String(Math.floor(ms / DAY)) });
  if (ms < 30 * DAY) return t("shell.ago.weeks", { n: String(Math.floor(ms / (7 * DAY))) });
  if (ms < 365 * DAY) return t("shell.ago.months", { n: String(Math.floor(ms / (30 * DAY))) });
  return t("shell.ago.years", { n: String(Math.floor(ms / (365 * DAY))) });
}

// Made once: a list of threads says every row's at once, and making a formatter costs far more than using one. Each is
// given the device's own clock as UTC, so it follows a device taken to another time zone, which one made there would not.
const DAY_FMT = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const TIME_FMT = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });

/** The same moment in full, for a tooltip: `Last turn, 7 Dec 14:32`. */
export function lastTurnTitle(at: number | null | undefined): string {
  const d = new Date(at || NaN);
  if (Number.isNaN(d.getTime())) return "";
  const here = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes());
  const say = timeWords(localeNow());
  const day = say ? dayWords(say, d, false) : DAY_FMT.format(here);
  const time = TIME_FMT.format(here);
  return t("shell.side.lastTurn", { time: `${day} ${time}` });
}

/** Keys in list order, split into the pinned and the rest, each in that order. */
export function splitPinned(keys: string[], pinned: Set<string>): { pinned: string[]; unpinned: string[] } {
  const on: string[] = [];
  const off: string[] = [];
  for (const k of keys) (pinned.has(k) ? on : off).push(k);
  return { pinned: on, unpinned: off };
}

/**
 * `moving` put before or after `target` within its own group: pinned among the pinned, the rest among the rest. The
 * group's whole new order, to send as `thread.reorder`; null when the move crosses groups, names a key not listed, or
 * changes nothing.
 */
export function reorderWithinGroup(keys: string[], pinned: Set<string>, moving: string, target: string, after: boolean): string[] | null {
  if (moving === target) return null;
  if (pinned.has(moving) !== pinned.has(target)) return null;
  const groups = splitPinned(keys, pinned);
  const group = pinned.has(moving) ? groups.pinned : groups.unpinned;
  if (!group.includes(moving) || !group.includes(target)) return null;
  const rest = group.filter((k) => k !== moving);
  rest.splice(rest.indexOf(target) + (after ? 1 : 0), 0, moving);
  return rest.join("\u0001") === group.join("\u0001") ? null : rest;
}

/** `moving` one place up (-1) or down (1) within its group: the group's new order and its new place, or null at an end. */
export function stepWithinGroup(keys: string[], pinned: Set<string>, moving: string, by: -1 | 1): { order: string[]; at: number; of: number } | null {
  const groups = splitPinned(keys, pinned);
  const group = pinned.has(moving) ? groups.pinned : groups.unpinned;
  const at = group.indexOf(moving);
  const to = at + by;
  if (at < 0 || to < 0 || to >= group.length) return null;
  const order = reorderWithinGroup(keys, pinned, moving, group[to]!, by > 0);
  return order ? { order, at: to, of: group.length } : null;
}

/**
 * The keys a list draws, in its order: all of them when `showAll`; else every pinned one, the first `shownLimit` of
 * the rest, and wherever they sit, the one on screen and any holding a draft.
 */
export function visibleThreadKeys(keys: string[], pinned: Set<string>, shownLimit: number, currentId: string | null, drafted: Set<string>, showAll: boolean): string[] {
  if (showAll) return keys;
  const keep = new Set<string>();
  let rest = 0;
  for (const k of keys) {
    if (pinned.has(k)) keep.add(k);
    else if (rest < shownLimit) {
      keep.add(k);
      rest++;
    }
  }
  if (currentId) keep.add(currentId);
  for (const k of drafted) keep.add(k);
  return keys.filter((k) => keep.has(k));
}
