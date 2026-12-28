// What a settle's toast says (Option C, #20442), with no page: `settle.tsx` turns a plan into the kit's toast and test
// /settle-batch.test.mjs reads it as data. One thread: `Settled “<Title>”` and Undo. Several (a sweep, a selection, or
// single settles in a row while the toast is still up): `Settled N threads`, `<First> and N-1 more`, Undo all and
// Details, a row a thread with its own Open and Restore. A toast that became a batch stays one as its threads are
// restored one by one from Details, so the drawer the member is in never folds under them.

import "../i18n/catalogs/en/shell";
import { t } from "../i18n/t";
import { andMore } from "../kit/andMore";
import { plainMarkdownTitle } from "../kit/plainMarkdown";

/** A thread a settle took, as read when it was settled. */
export type SettledThread = { id: string; title: string; project: string | null };

/** What `threads.settle_idle` answers: the threads it settled, each once, and the titles it gave for them. */
export type HubSettled = { threads: string[]; titles: ReadonlyMap<string, string> };

/** The threads and titles `threads.settle_idle` says it settled: none for an answer that names none. */
export function settledByHub(output: unknown): HubSettled {
  const o = (output ?? {}) as { threads?: unknown; titles?: unknown };
  const threads = Array.isArray(o.threads) ? [...new Set(o.threads.filter((t): t is string => typeof t === "string" && t.length > 0))] : [];
  const titles = new Map<string, string>();
  if (o.titles && typeof o.titles === "object" && !Array.isArray(o.titles)) {
    for (const [id, title] of Object.entries(o.titles as Record<string, unknown>)) if (typeof title === "string" && title.trim()) titles.set(id, title);
  }
  return { threads, titles };
}

/**
 * Each thread the hub settled as its toast tells it: its name and place as this device holds its row (`local`), else the
 * hub's title for it and the place it was settled in (`project`), so one outside the device's copy is never "New thread"
 * nor opened in Home from Details.
 */
export function settledFromHub(
  hub: HubSettled,
  project: string | null,
  local: (id: string) => { title?: unknown; project?: unknown } | undefined,
): SettledThread[] {
  return hub.threads.map((id) => {
    const row = local(id);
    const title = (typeof row?.title === "string" ? row.title.trim() : "") || hub.titles.get(id) || t("common.untitledThread");
    const place = typeof row?.project === "string" && row.project ? row.project : project;
    return { id, title, project: place };
  });
}

/** A thread's id as the hub makes it: anything else (a corrupt address or draft key) is never sent. */
export const THREAD_ID = /^thr_[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

/** The threads to leave out, each once, only well-formed thread ids. */
export const settleExclude = (ids: readonly string[]): string[] => [...new Set(ids.filter((id) => THREAD_ID.test(id)))];

/** What the toast says, and what it offers. */
export type SettlePlan = {
  text: string;
  subtitle?: string;
  undo: string;
  /** A batch's Details: one row a thread, in the order settled. */
  rows?: SettledThread[];
};

/** A thread's title as a toast says it: in plain words, as its head and its row do (an agent may title one in markdown). */
export const settledTitle = (title: string): string => plainMarkdownTitle(title) || title.trim() || t("common.thread");
const said = (it: SettledThread): SettledThread => ({ ...it, title: settledTitle(it.title) });

/** The toast for the threads still settled in a run (`batch`: it has shown two or more). Null when none is left. */
export function planSettleToast(all: readonly SettledThread[], batch = all.length > 1): SettlePlan | null {
  const items = all.map(said);
  const first = items[0];
  if (!first) return null;
  if (!batch) return { text: t("shell.settle.settled.one", { title: first.title }), undo: t("common.undo") };
  return {
    text: items.length === 1 ? t("shell.settle.settled.batchOne") : t("shell.settle.settled.many", { n: String(items.length) }),
    subtitle: items.length > 1 ? andMore(first.title, items.length - 1) : first.title,
    undo: t("shell.settle.undoAll"),
    rows: items,
  };
}

/** A run's threads with `more` joined: each once, by id, in the order first settled (one settled again keeps its place). */
export function joinRun(before: readonly SettledThread[], more: readonly SettledThread[]): SettledThread[] {
  const out = [...before];
  const seen = new Set(out.map((t) => t.id));
  for (const t of more) {
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    out.push(t);
  }
  return out;
}

/** A run's threads with one restored on its own taken out. */
export const withoutThread = (items: readonly SettledThread[], id: string): SettledThread[] => items.filter((t) => t.id !== id);

/**
 * A run's threads still settled: one brought back some other way (from Settled, the thread's More) leaves the run, so a
 * later settle never counts it again or Undo all sends it back twice. `state` reads a thread's state now (undefined: its
 * row is not on this device). `seen` keeps the threads seen settled here: one is dropped only once it was seen settled
 * and is not now, so a settle the device has not heard back yet is never mistaken for a restore.
 */
export function stillSettled(items: readonly SettledThread[], state: (id: string) => string | undefined, seen: Set<string>): SettledThread[] {
  return items.filter((t) => {
    const s = state(t.id);
    if (s === "archived") seen.add(t.id);
    return s === undefined || s === "archived" || !seen.has(t.id);
  });
}
