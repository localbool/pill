// Hive activity: the hidden workers the hub opens with a project's Hive
// (`origin.hidden`), each reacting to one scope (`origin.scope`): a task, an
// outcome, or the project as a whole (its check-in; a worker from before
// scopes is the project's). They are never listed among Discussions, picked
// or searched by default (`listedThread`, `hubCheckIn`): they are read on the
// project's Agent discussions, and an outcome's own are its page's check-ins
// fold (`outcome/CheckIns.tsx`), so every decision Hive took on its own stays
// open to inspection.

import type { ListSpec, Row, ThreadsPageQuery } from "@pill/sync";
import { hubCheckIn, promoted } from "./messageable";
import { isOutcomeId } from "../ids";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/thread";
import "../i18n/catalogs/en/threadBoot";
import type { Key } from "../i18n/types";

const s = (v: unknown): string => (typeof v === "string" ? v : "");

export type ScopeKind = "item" | "outcome" | "project";

export interface WorkerScope {
  kind: ScopeKind;
  id: string;
}

/** How many of a project's hidden workers are read, newest first: enough to audit, never the whole history. */
export const HIVE_ACTIVITY_LIMIT = 60;

/** A project's hidden Hive workers, newest first: `limit` of them (more once pages of them were read). */
export function hiveActivitySpec(project: string, limit = HIVE_ACTIVITY_LIMIT): ListSpec {
  return {
    kind: "thread",
    where: { project, "origin.hidden": true },
    order: [{ field: "created_rev", desc: true }],
    limit,
  };
}

/**
 * The hub's pages a working set reads a project's hidden Hive workers from: its agents' threads, narrowed to the hidden
 * check-ins on a hub that narrows pages (`filters`, `threads_page_filters`), every agent's thread on an older one. With
 * a real `outcome` (never "Other", a project's tasks in no outcome), on a hub that scopes pages (`threads_page_scopes`,
 * which a caller checks: a hub of S3c would answer it unscoped), those bearing on that outcome alone: its own, its
 * parts', and their tasks'.
 */
export function hiveActivityPageQuery(project: string, filters: boolean, outcome?: string | null): ThreadsPageQuery {
  // Only an id the hub parses ("Other" is none; nor is a malformed one from a link): a frame it cannot parse drops the line.
  if (isOutcomeId(outcome)) return { project, bucket: "agent", hiddenHub: true, outcome };
  return filters ? { project, bucket: "agent", hiddenHub: true } : { project, bucket: "agent" };
}

/** The ids an outcome's own pages of check-ins gave, kept across lines: `key` names the project and outcome they are of. */
export interface StickyIds {
  key: string;
  ids: readonly string[];
}

const NO_STICKY: StickyIds = Object.freeze({ key: "", ids: Object.freeze([]) as readonly string[] });

/**
 * The ids an outcome's scoped pages gave, kept while the same outcome shows (`key`, its project and id; "" when the
 * page is not scoped): each page's ids added to those already kept. A new line starts the pages again (`relink` reads
 * page 1 alone, its ids none until it lands), and never lets go of the rows read before it, which the device still
 * holds; another outcome starts afresh. The same object back when nothing was added, so nothing redraws.
 */
export function stickyWorkerIds(prev: StickyIds | undefined, key: string, got: readonly string[]): StickyIds {
  if (!key) return NO_STICKY;
  const base = prev && prev.key === key ? prev.ids : [];
  const seen = new Set(base);
  const added = got.filter((id) => !seen.has(id));
  if (!added.length && prev && prev.key === key) return prev;
  return { key, ids: [...base, ...added] };
}

/**
 * How many rows of an outcome's scoped list the device holds and draws: the ids its pages gave (`stickyWorkerIds`),
 * never more than the hub's `total` (a row read before a relink may since have left the list). A relink reads page 1
 * again alone, so its `loaded` says 50 while the pages past it are still drawn: "Load more" counts from this, and a press
 * reads on past these rows (`atLeast`) rather than read again a page already drawn.
 */
export function stickyHeld(sticky: StickyIds, total: number | null): number {
  return total === null ? sticky.ids.length : Math.min(sticky.ids.length, total);
}

/**
 * An outcome and its parts at any depth, from the project's outcome rows (each names its `parent`), as the hub scopes an
 * outcome's page of check-ins (`Mirror::outcome_subtree`): the outcome itself even when no row of it is held, and a loop
 * of parents read once round.
 */
export function outcomeSubtree(outcomes: readonly Row[], root: string): Set<string> {
  const children = new Map<string, string[]>();
  for (const o of outcomes) {
    const parent = s(o.parent);
    if (!parent) continue;
    const list = children.get(parent);
    if (list) list.push(s(o.id));
    else children.set(parent, [s(o.id)]);
  }
  const out = new Set([root]);
  const next = [root];
  while (next.length) {
    for (const child of children.get(next.pop()!) ?? []) {
      if (out.has(child)) continue;
      out.add(child);
      next.push(child);
    }
  }
  return out;
}

/**
 * The rows the check-ins are read from, by id: the project's newest hidden workers the device holds (`listed`, cut to
 * `HIVE_ACTIVITY_LIMIT` or the pages read), then every one the hub's pages of them gave (`paged`), so an outcome's own
 * page is never cut out by newer check-ins of other outcomes the device holds. Each once.
 */
export function heldWorkerKeys(listed: readonly string[], paged: readonly string[]): string[] {
  if (!paged.length) return listed as string[];
  const seen = new Set(listed);
  return [...listed, ...paged.filter((id) => !seen.has(id))];
}

/** Whether a thread row is a hidden worker the hub opened with Hive. */
export function isHiveWorker(row: Row | null | undefined): boolean {
  const origin = row?.origin as Row | null | undefined;
  return !!row && s(origin?.kind) === "hub" && hubCheckIn(origin?.hidden);
}

/** What a hidden worker reacts to: its recorded scope, or the project's for one from before scopes. */
export function workerScope(row: Row | null | undefined): WorkerScope | null {
  if (!isHiveWorker(row)) return null;
  const scope = (row!.origin as Row).scope as Row | null | undefined;
  const kind = s(scope?.kind);
  if (kind === "item" && s(scope?.item)) return { kind, id: s(scope?.item) };
  if (kind === "outcome" && s(scope?.outcome)) return { kind, id: s(scope?.outcome) };
  if (kind === "project" && s(scope?.project)) return { kind, id: s(scope?.project) };
  return s(row!.project) ? { kind: "project", id: s(row!.project) } : null;
}

/** The badge a scope shows: the words the app uses for it. */
export function scopeLabel(kind: ScopeKind): string {
  return kind === "item" ? t("thread.hive.scope.item") : kind === "outcome" ? t("thread.hive.scope.outcome") : t("thread.hive.scope.project");
}

export type WorkerStatus = "running" | "queued" | "waiting" | "failed" | "done";

/** Whether the hub told a worker something no turn has taken yet (its `told:` messages). */
function toldWaiting(row: Row): boolean {
  return Array.isArray(row.queued) && (row.queued as Row[]).some((m) => s(m?.id).startsWith("told:"));
}

/**
 * Where a worker stands: running a turn, waiting for room, open with something left, failed (its last turn failed and
 * nothing new waits for it: as the hub counts it, it takes no room), or done.
 */
export function workerStatus(row: Row): WorkerStatus {
  const state = s(row.state);
  if (state === "running") return "running";
  if (state === "queued") return "queued";
  if (state === "archived") return "done";
  if (s((row.last_turn as Row | null | undefined)?.how) === "failed" && !toldWaiting(row)) return "failed";
  return "waiting";
}

const WORKER_SAYS = {
  running: "threadBoot.note.state.running",
  queued: "threadBoot.note.state.queued",
  waiting: "threadBoot.note.state.idle",
  failed: "threadBoot.note.state.failed",
  done: "threadBoot.note.state.settled",
} as const satisfies Record<WorkerStatus, Key>;

/** A worker's state in words (UNIFIED_SPEC 7.5): "Idle" for one open with nothing running, "Settled" for one done. */
export const workerSaid = (status: WorkerStatus): string => t(WORKER_SAYS[status]);

/** When a worker last did anything: its last progress, its turn's start, or when it was opened. */
export function workerAt(row: Row): number | null {
  const at = [row.last_at, row.running_since, (row.last_turn as Row | null | undefined)?.at].map(Number).filter((n) => Number.isFinite(n) && n > 0);
  return at.length ? Math.max(...at) : null;
}

/** Newest first: by when each was opened (`created_rev`), the id breaking a tie. */
export function newestFirst(rows: Row[]): Row[] {
  return [...rows].sort((a, b) => Number(b.created_rev ?? 0) - Number(a.created_rev ?? 0) || s(b.id).localeCompare(s(a.id)));
}

/**
 * The workers that bear on an outcome: scoped to it or to one of its parts (`outcomes`, the outcome and its parts'
 * ids), or to a task in any of them (`itemOutcome`, a task's id to its outcome's). A task's worker is linked to its
 * task's outcome too (`row.outcomes`), so it is found even before the task is read.
 */
export function workersForOutcome(rows: Row[], outcomes: ReadonlySet<string>, itemOutcome: (item: string) => string | null): Row[] {
  return newestFirst(
    rows.filter((row) => {
      const scope = workerScope(row);
      if (!scope) return false;
      if (scope.kind === "outcome") return outcomes.has(scope.id);
      if (scope.kind === "project") return false;
      const linked = Array.isArray(row.outcomes) && (row.outcomes as unknown[]).some((o) => outcomes.has(s(o)));
      const of = itemOutcome(scope.id);
      return linked || (!!of && outcomes.has(of));
    }),
  );
}

/**
 * The workers that bear on a project's "Other", its tasks in no outcome (`itemIds`, open or closed): those scoped to
 * one of those tasks. A worker scoped to an outcome or to the project is never one of them.
 */
export function workersForOther(rows: Row[], itemIds: ReadonlySet<string>): Row[] {
  return newestFirst(
    rows.filter((row) => {
      const scope = workerScope(row);
      return scope?.kind === "item" && itemIds.has(scope.id);
    }),
  );
}

/** A project's workers by scope kind, each newest first. */
export function groupByScope(rows: Row[]): Record<ScopeKind, Row[]> {
  const out: Record<ScopeKind, Row[]> = { item: [], outcome: [], project: [] };
  for (const row of newestFirst(rows)) {
    const scope = workerScope(row);
    if (scope) out[scope.kind].push(row);
  }
  return out;
}

/** How many of these workers are still under way (running, queued or open; a failed one is not). */
export function liveCount(rows: Row[]): number {
  return rows.filter((row) => {
    const status = workerStatus(row);
    return status !== "done" && status !== "failed";
  }).length;
}

/** How many of these run a turn now: what the check-ins fold adds to its count (its rows whose word is "Running"). */
export function runningCount(rows: Row[]): number {
  return rows.filter((row) => workerStatus(row) === "running").length;
}

/** The check-ins fold's line (UNIFIED_SPEC 7.10): "1 check-in", "4 check-ins, 1 running"; the running part only while one runs. */
export function checkInsSummary(total: number, running: number): string {
  if (total === 1) return running > 0 ? t("thread.hive.checkIns.oneRunning", { m: running }) : t("thread.hive.checkIns.one");
  return running > 0 ? t("thread.hive.checkIns.manyRunning", { n: total, m: running }) : t("thread.hive.checkIns.many", { n: total });
}

/**
 * What an outcome's check-in was for, in words: "For this outcome", "For a part" (one of its parts, the default words
 * until the owner says otherwise: B8) or "For a task".
 */
export function checkInFor(row: Row, outcome: string): string {
  const scope = workerScope(row);
  if (scope?.kind === "outcome") return scope.id === outcome ? t("thread.hive.for.outcome") : t("thread.hive.for.part");
  return scope?.kind === "item" ? t("thread.hive.for.task") : t("thread.hive.for.project");
}

// ------------------------------------------------------------------ agent discussions
// A project's Agent discussions (`#/p/<project>/agent-discussions`): every Hive thread an agent opened (`origin.kind`
// `thread`: a discussion a thread started, or a thread a Hive agent spawned) or the hub opened (`hub`, its hidden
// workers among them), the latest activity first. A routine's run, a helper and a task thread in another role are not
// Hive's discussions; one the member pinned, wrote in (`joined_at`) or replied in is listed among Discussions instead,
// so each has one home (a member's reply pins it: `needsPinOnReply`).

/** How many rows the page draws at first, and how many more each "Show older" adds. */
export const AGENT_DISCUSSIONS_PAGE = 80;

/** The screen's filters: every one, those under way (running or queued), and the hub's check-ins. */
export type AgentFilter = "all" | "running" | "checkins";
export const AGENT_FILTERS: ReadonlyArray<[AgentFilter, string]> = [
  ["all", "All"],
  ["running", "Running"],
  ["checkins", "Check-ins"],
];

/**
 * The fields of a thread the page sorts, counts and tells apart by, picked over every Hive thread of the project (one
 * subscription, as the sidebar's groups are): whose it is, where it stands, and when it last moved.
 */
export const AGENT_PICKED = [
  "role",
  "origin.kind",
  "origin.hidden",
  "parent.as",
  "pinned",
  "turn_by.kind",
  "joined_at",
  "project_setup",
  "state",
  "queued",
  "last_turn.how",
  "last_turn.at",
  "last_at",
  "running_since",
  "created_rev",
];

/**
 * The list the screen reads: every thread in the project's Hive role, none left out by a window, so an old discussion
 * that runs now or was opened days ago is still found. None until the Hive role is known (`hive`), so a task thread
 * never flashes in.
 */
export function agentDiscussionSpec(project: string, hive: string | null | undefined): ListSpec | null {
  if (!project || !hive) return null;
  return { kind: "thread", where: { project, role: hive } };
}

/** A picked snapshot (its fields keyed by dotted path) as a row the classifiers read, its key as its id. */
export function pickedRow(id: string, picked: Row | null | undefined): Row {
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

/**
 * Whether a whole thread row is the member's (pinned, a person wrote in it: `joined_at`, or the turn it took last was
 * theirs), read as `promoted` reads picks, so a joined thread is never listed both here and under Discussions.
 */
function promotedRow(row: Row): boolean {
  const by = (row.turn_by as Row | null | undefined)?.kind ?? null;
  return promoted({ pinned: row.pinned ?? null, "turn_by.kind": by, joined_at: row.joined_at ?? null }, s(row.id));
}

/**
 * Whether a thread row belongs under Agent discussions: a Hive thread (`hive`, the project's Hive role) an agent or
 * the hub opened, never a routine's run or a helper, and not one the member took as theirs (a hidden worker is never
 * the member's: it is read here whatever is done with it).
 */
export function isAgentDiscussion(row: Row | null | undefined, hive: string | null | undefined): boolean {
  if (!row || !hive || s(row.role) !== hive) return false;
  const origin = row.origin as Row | null | undefined;
  const kind = s(origin?.kind);
  if (kind !== "thread" && kind !== "hub") return false;
  if (s((row.parent as Row | null | undefined)?.as) === "helper") return false;
  if (hubCheckIn(origin?.hidden)) return true;
  // A project's Project setup discussion is the member's from the start: listed under Discussions, never here.
  if (row.project_setup === true) return false;
  return !promotedRow(row);
}

/** A check-in: what the hub opened with Hive, hidden or not. */
export function isCheckIn(row: Row): boolean {
  return s((row.origin as Row | null | undefined)?.kind) === "hub";
}

/** Whether a thread runs a turn now or waits for room to. */
export function isUnderWay(row: Row): boolean {
  const status = workerStatus(row);
  return status === "running" || status === "queued";
}

/** The rows under one filter. */
export function filterAgentDiscussions(rows: Row[], filter: AgentFilter): Row[] {
  if (filter === "running") return rows.filter(isUnderWay);
  if (filter === "checkins") return rows.filter(isCheckIn);
  return rows;
}

/** How many rows each filter holds, for its count. */
export function agentFilterCounts(rows: Row[]): Record<AgentFilter, number> {
  return { all: rows.length, running: rows.filter(isUnderWay).length, checkins: rows.filter(isCheckIn).length };
}

/** Latest activity first: when each last moved (`workerAt`), then when it was opened (`created_rev`), the id breaking a tie. */
export function byActivity(rows: Row[]): Row[] {
  return [...rows].sort(
    (a, b) => (workerAt(b) ?? 0) - (workerAt(a) ?? 0) || Number(b.created_rev ?? 0) - Number(a.created_rev ?? 0) || s(b.id).localeCompare(s(a.id)),
  );
}

/**
 * The screen's rows from the picked list (every Hive thread of the project): those that belong here, each once, the
 * latest activity first. Counted and filtered whole; the page only draws a window of them (`AGENT_DISCUSSIONS_PAGE`).
 */
export function agentDiscussionRows(keys: readonly string[], picked: Readonly<Record<string, Row>>, hive: string | null | undefined): Row[] {
  const seen = new Set<string>();
  const out: Row[] = [];
  for (const id of keys) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const row = pickedRow(id, picked[id]);
    if (isAgentDiscussion(row, hive)) out.push(row);
  }
  return byActivity(out);
}

/** A row's title, or what it is when it has none yet. */
export function agentTitle(row: Row): string {
  return plainWords(s(row.title)).replace(/^Hive:\s+(?=\S)/, "") || (isCheckIn(row) ? t("thread.hive.checkIn") : t("thread.hive.agentDiscussion"));
}

/** An id as the record writes them (`thr_01M9…`): never shown as words. */
const RAW_ID = /\b[a-z]{2,4}_[0-9A-HJKMNP-TV-Z]{20,}\b/g;

/**
 * Words for a reader: any raw id taken out, the spaces it leaves closed up, and what it leaves dangling at either end
 * (a colon, a dash, a comma before where the id was) dropped. Words with no id are left as they are (".NET upgrade").
 */
export function plainWords(text: string): string {
  const stripped = text.replace(RAW_ID, "");
  if (stripped === text) return text.trim();
  return stripped
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([,.;:])/g, "$1")
    .trim()
    .replace(/^[\s,.;:\-\u2013\u2014]+/, "")
    .replace(/[\s,;:\-\u2013\u2014]+$/, "")
    .trim();
}

/** The `why` every hidden worker the hub opens carries: says nothing a row's title and badge do not. */
const HIVE_CHECK_IN_WHY = "hive check-in";

/** Where a row came from, in words: a badge (a hidden worker's scope) and a line. */
export interface AgentSource {
  badge: string | null;
  text: string;
}

/**
 * Where a row came from, in plain words and never an id: the discussion an agent opened it from (`from`, that thread's
 * title when the copy holds it), what a hidden worker reacted to, or why the hub opened it. A `why` that only repeats
 * the row's title (the hub names a discussion it opens by why) or the hidden workers' own constant says nothing.
 */
export function agentSource(row: Row, from: string | null | undefined): AgentSource {
  const origin = (row.origin as Row | null | undefined) ?? {};
  const kind = s(origin.kind);
  if (kind === "thread") {
    const title = plainWords(s(from));
    return { badge: null, text: title ? t("thread.hive.fromNamed", { title }) : t("thread.hive.fromThread") };
  }
  const why = plainWords(s(origin.why));
  const said = why.toLowerCase();
  const distinct = why && said !== agentTitle(row).toLowerCase() && said !== HIVE_CHECK_IN_WHY ? why : "";
  if (isHiveWorker(row)) return { badge: scopeLabel(workerScope(row)?.kind ?? "project"), text: distinct };
  return { badge: null, text: distinct || t("thread.hive.byHub") };
}
