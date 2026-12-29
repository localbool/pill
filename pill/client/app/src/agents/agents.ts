// Agent discussions (UNIFIED_SPEC 7.5; slice S5): every discussion an agent or Pill opened in a project, in one list
// away from the sidebar, read from the project's menu (`#/p/<project>/agents`). Pure: the screen reads its rows here,
// and the tests read the same words.
//
// The list holds every thread in the project's Hive role whose `origin.kind` is `thread` (an agent opened it) or `hub`
// (Pill opened it, its check-ins among them), joined or not: one the member pinned or wrote in is in Discussions too,
// and here it shows its Pin pressed. A helper (`parent.as` is `helper`) and a routine's run are never listed.

import type { Row } from "@pill/sync";
import { hubCheckIn, wroteIn } from "../thread/messageable";
import { runsNow } from "../shell/grouping";
import "../i18n/catalogs/en/fleet";
import "../i18n/catalogs/en/settings";
import { t } from "../i18n/t";

const s = (v: unknown): string => (typeof v === "string" ? v : "");

/** How many rows the list draws, and how many more each "Show more" adds (B8: 60 at a time). */
export const AGENTS_PAGE = 60;

/** The pane width (of the screen's own root) from which the list is a table; under it each row folds to two lines. */
export const AGENTS_TABLE_AT = 640;

/** How long the list may take to answer before the screen says it did not load. */
export const AGENTS_LOAD_MS = 8000;

/** The filter: every one, those running, and what Pill opened. */
export type AgentsFilter = "all" | "running" | "checkins";
export const AGENTS_FILTERS = (): ReadonlyArray<[AgentsFilter, string]> => [
  ["all", t("settings.agents.all")],
  ["running", t("settings.agents.running")],
  ["checkins", t("settings.agents.checkIns")],
];

/** The fields of each Hive thread the list tells apart, orders and counts by: one subscription for the whole role. */
export const AGENTS_PICKED = [
  "role",
  "origin.kind",
  "origin.hidden",
  "parent.as",
  "pinned",
  "turn_by.kind",
  "joined_at",
  "state",
  "turn",
  "queued",
  "quiet.stuck_at",
  "last_turn.how",
  "last_turn.at",
  "last_at",
  "running_since",
  "created_rev",
];

/** A picked snapshot (its fields keyed by dotted path) as a row, its key as its id. */
export function rowOf(id: string, picked: Readonly<Row> | null | undefined): Row {
  const out: Row = { id };
  for (const [path, value] of Object.entries(picked ?? {})) {
    if (value === undefined) continue;
    const parts = path.split(".");
    let at: Row = out;
    for (const part of parts.slice(0, -1)) {
      const next = at[part];
      at = (at[part] = next && typeof next === "object" && !Array.isArray(next) ? (next as Row) : {}) as Row;
    }
    at[parts[parts.length - 1]!] = value;
  }
  return out;
}

/** Whether a Hive thread (`hive`, the project's Hive role) belongs in the list: an agent or Pill opened it, and it is no helper. */
export function isAgentOpened(row: Row | null | undefined, hive: string | null | undefined): boolean {
  if (!row || !hive || s(row.role) !== hive) return false;
  const kind = s((row.origin as Row | null | undefined)?.kind);
  if (kind !== "thread" && kind !== "hub") return false;
  return s((row.parent as Row | null | undefined)?.as) !== "helper";
}

/** What Pill opened: a check-in, hidden or not. */
export function isCheckIn(row: Row): boolean {
  return s((row.origin as Row | null | undefined)?.kind) === "hub";
}

/** Whether a thread is in the sidebar's Discussions: pinned, or a person wrote in it. A hidden check-in never is. */
export function inDiscussions(row: Row): boolean {
  if (hubCheckIn((row.origin as Row | null | undefined)?.hidden)) return false;
  return row.pinned === true || wroteIn(row);
}

/** When a thread last moved: the latest of its last activity, its running turn's start and its last turn. */
export function lastActive(row: Row): number | null {
  const at = [row.last_at, row.running_since, (row.last_turn as Row | null | undefined)?.at].map(Number).filter((n) => Number.isFinite(n) && n > 0);
  return at.length ? Math.max(...at) : null;
}

/** Last active first; of two at the same moment the one opened later leads, the id breaking a tie. */
export function byLastActive(rows: Row[]): Row[] {
  return [...rows].sort(
    (a, b) => (lastActive(b) ?? 0) - (lastActive(a) ?? 0) || Number(b.created_rev ?? 0) - Number(a.created_rev ?? 0) || s(b.id).localeCompare(s(a.id)),
  );
}

/** The list's rows from the picked list of the role's threads: each once, last active first. */
export function agentsRows(keys: readonly string[], picked: Readonly<Record<string, Row>>, hive: string | null | undefined): Row[] {
  const seen = new Set<string>();
  const out: Row[] = [];
  for (const id of keys) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const row = rowOf(id, picked[id]);
    if (isAgentOpened(row, hive)) out.push(row);
  }
  return byLastActive(out);
}

/** A state word (ruling 33's vocabulary, 7.5's order): never a dot or an icon. */
/** One of `stateWord`'s words, in the language the app speaks: "Waiting on you", "Stuck", "Queued", "Running", "Settled", "Failed", "Idle". */
export type AgentsState = string;

/**
 * The one word a row's "State" shows, the first that fits: an open ask waits for the member (`needs`, the threads
 * holding one), stuck, queued, running, settled (archived; before failed, as the shipped list orders it, B8), failed
 * (the last turn failed), else idle.
 */
export function stateWord(row: Row, needs: ReadonlySet<string>): AgentsState {
  if (needs.has(s(row.id))) return t("settings.agents.waiting");
  if ((row.quiet as Row | null | undefined)?.stuck_at) return t("settings.agents.stuck");
  if (row.state === "queued") return t("settings.agents.queued");
  if (runsNow(row)) return t("settings.agents.running");
  if (row.state === "archived") return t("settings.agents.settled");
  if (s((row.last_turn as Row | null | undefined)?.how) === "failed") return t("fleet.progress.failed");
  return t("settings.agents.idle");
}

/** The fault colour is for what is broken or waits on the member (ruling 46): "Waiting on you", "Stuck" and "Failed". */
export function faultWord(word: AgentsState): boolean {
  return word === t("settings.agents.waiting") || word === t("settings.agents.stuck") || word === t("fleet.progress.failed");
}

/** The rows under one filter: "Running" holds the rows whose word is "Running"; "Check-ins" what Pill opened. */
export function filterAgents(rows: Row[], filter: AgentsFilter, needs: ReadonlySet<string>): Row[] {
  if (filter === "running") return rows.filter((r) => stateWord(r, needs) === t("settings.agents.running"));
  if (filter === "checkins") return rows.filter(isCheckIn);
  return rows;
}

/** The count beside the filter, for what it leaves: "12 discussions", "3 running", "5 check-ins", or none. */
export function countWords(n: number, filter: AgentsFilter): string {
  if (filter === "running") return n ? t("settings.agents.running2", { n }) : t("settings.agents.noneRunning");
  if (filter === "checkins") return n === 0 ? t("settings.agents.noCheckIns") : n === 1 ? t("settings.agents.n1Check") : t("settings.agents.checkIns2", { n });
  return n === 1 ? t("settings.agents.n1Discussion") : t("settings.agents.discussions", { n });
}

/** What "Show more" adds and says (ruling 15, a paged list): "Show 60 more", or the number left when it is fewer. */
export function moreWords(left: number, page = AGENTS_PAGE): string | null {
  return left > 0 ? t("settings.agents.showMore", { left: Math.min(page, left) }) : null;
}

/** Empty: nothing yet, or nothing under a filter, with what it says under its title. */
export function emptyWords(filter: AgentsFilter): { title: string; text?: string } {
  if (filter === "running") return { title: t("settings.agents.noneRunning") };
  if (filter === "checkins") return { title: t("settings.agents.noCheckInsYet"), text: t("settings.agents.checkPillAsksHiveLook") };
  return { title: t("settings.agents.noAgentActivityYet"), text: t("settings.agents.discussionsAgentsOpenProjectShow") };
}

/** The failed load (ruling 30). */
export const AGENTS_FAILED = () => t("settings.agents.agentActivityDidNotLoad");

/** What a check-in was opened for, from its scope (`origin.scope.kind`). */
const PILL_FOR: Record<string, string> = { get item() { return t("settings.agents.pillTask"); }, get outcome() { return t("settings.agents.pillOutcome"); }, get project() { return t("settings.agents.pillProject"); } };

/**
 * "Started by", in words and never an id: for what an agent opened, its role and its thread's title ("Review in
 * Checkout redesign"), or "Another discussion" when that thread cannot be read; for what Pill opened, what it was for.
 * `origin.why` never shows.
 */
export function startedBy(row: Row, opener: { title?: string; role?: string } | null | undefined): string {
  const origin = (row.origin as Row | null | undefined) ?? {};
  if (s(origin.kind) === "hub") return PILL_FOR[s((origin.scope as Row | null | undefined)?.kind)] ?? "Pill";
  const title = s(opener?.title).trim();
  const role = s(opener?.role).trim();
  if (!title) return t("settings.agents.anotherDiscussion");
  return role ? t("settings.agents.in", { role, title }) : title;
}

/** A row's title, or "Untitled discussion". Every row here is Hive's, so the "Hive:" a task's discussion is titled with goes unsaid. */
export function titleOf(row: Row): string {
  return s(row.title).trim().replace(/^Hive:\s+(?=\S)/, "") || t("settings.agents.untitledDiscussion");
}
