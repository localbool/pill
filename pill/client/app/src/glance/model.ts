// What a project's overview and Home's say, worked out of rows the device already holds. Pure (no page), so the unit
// tests read it as it is.

import type { Row } from "@pill/sync";
import type { Stand } from "../outcome/stand";
import { hubCheckIn } from "../thread/messageable";
import "../i18n/catalogs/en/home";
import { localeNow } from "../i18n/current";
import { t } from "../i18n/t";

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** How an outcome's open tasks stand: how many are owed, how many an agent works on now, and what holds the rest up. */
export interface Tally {
  open: number;
  active: number;
  you: number;
  stuck: number;
}

export function tally(open: readonly Row[], stand: (item: Row) => Stand): Tally {
  const t: Tally = { open: open.length, active: 0, you: 0, stuck: 0 };
  for (const i of open) {
    const s = stand(i);
    if (s === "moving") t.active++;
    else if (s === "you") t.you++;
    else if (s === "stuck") t.stuck++;
  }
  return t;
}

/** What an outcome's row flags: tasks that are stuck, else those on the member. Nothing else is worth a look from here. */
export const flag = (of: Tally): string => (of.stuck ? t("home.glance.stuck", { n: String(of.stuck) }) : of.you ? t("home.glance.onYou", { n: String(of.you) }) : "");

/** How far a capsule is filled, in hundredths: the share of what is open that is active. Any at all shows at least 8. */
export const fill = (t: Tally): number => (t.active ? Math.max(8, Math.round((t.active / t.open) * 100)) : 0);

/**
 * Threads at work now, the longest running first: a turn that starts comes in under the ones that run, so a row stands
 * still while it works, and the four an overview shows are never only the last to start. A contact's conversation is
 * the Assistant's, and a check-in the hub opened with Hive on its own is housekeeping: neither is listed.
 */
export function atWork(threads: readonly Row[]): Row[] {
  const since = (t: Row) => Number(t.running_since) || Number.MAX_SAFE_INTEGER;
  const listed = (t: Row) => t.state === "running" && text(obj(t.origin).kind) !== "channel" && !hubCheckIn(obj(t.origin).hidden);
  return threads.filter(listed).sort((a, b) => since(a) - since(b));
}

/**
 * What a thread is doing, from its last line, when that reads as words ("Checking threads", "Read payouts/retry.go"):
 * none for one that only repeats its title, or for a line of code or config caught as a reply streams (`log:`,
 * `trusted_proxies: [10.20`, `.frame(width: g.size`). A sentence still being written is left out: words count once they
 * end, or when they say an act ("Read 6 files", "Running the tests").
 */
export function doing(thread: Row): string {
  const said = text(thread.last_line).replace(/[`*]+/g, "").replace(/\s+/g, " ").trim();
  const line = /^(.*[.!?])\s+[^.!?]*$/.exec(said)?.[1] ?? said;
  if (line.toLowerCase() === text(thread.title).trim().toLowerCase()) return "";
  const whole = /[.!?…]["'”’)]?$/.test(line) || /^(?:\p{Lu}\p{Ll}+(?:ing|ed)|Read|Ran|Wrote|Sent|Built|Found|Made|Set)\b/u.test(line);
  return whole && /^["'“‘]?[\p{Lu}\p{N}]/u.test(line) && /\s\S/.test(line) && !/[{}[\]<>=;]|[(:]$/.test(line) ? line : "";
}

/** The day, as a page's title says it: "Tuesday 22 December", in the reader's own language and time: the app's, where it speaks Chinese. */
export function today(at: number, locale: string | undefined = localeNow() === "en" ? undefined : localeNow()): string {
  return new Date(at).toLocaleDateString(locale, { weekday: "long", day: "numeric", month: "long" }).replace(",", "");
}
