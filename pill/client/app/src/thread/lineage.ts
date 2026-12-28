// A thread's way back up to where it began: its parent (`parent.thread`), else the discussion an agent opened it from
// (`origin.thread`) in the same project, as the hub's own lineage reads them (a discussion started from another
// project's thread is a root of its own there). Pure: the data layer's lineage walk (`sync.ts`) and a thread's crumbs
// (`Thread.tsx`) both step this way.

import type { Row } from "@pill/sync";
import { t as say } from "../i18n/t";
import "../i18n/catalogs/en/threadBoot";
import type { Key } from "../i18n/types";

const s = (v: unknown): string => (typeof v === "string" ? v : "");

/** The thread an agent opened a thread from (`origin.thread`), when one did. */
export function originThread(row: Row | null | undefined): string | null {
  const origin = row?.origin as Row | null | undefined;
  return s(origin?.kind) === "thread" && s(origin?.thread) ? s(origin?.thread) : null;
}

/**
 * One step up a thread's lineage: its parent, else the thread an agent opened it from. `rowOf` reads that thread when
 * the step is an origin, so one from another project ends the way up; one the copy does not hold yet is stepped to
 * (the walk stops there and runs again when it comes).
 */
export function lineageUp(row: Row | null | undefined, rowOf?: (id: string) => Row | null | undefined): string | null {
  const parent = s((row?.parent as Row | null | undefined)?.thread);
  if (parent) return parent;
  const from = originThread(row);
  if (!from) return null;
  const there = rowOf?.(from);
  if (there && s(there.project) !== s(row?.project)) return null;
  return from;
}

/**
 * A thread's way up, nearest first: from `start`, each step its parent or the thread an agent opened it from in the
 * same project (`lineageUp`), until a thread `rowOf` does not hold, one in another project reached by an origin, one
 * already on the way (or `own`, the thread itself: a link that loops is cut where it does), or `max` steps.
 * `startProject`: the project of the thread the walk is for, when `start` is its origin rather than its parent.
 */
export function lineageWalk(
  start: string | null | undefined,
  own: string | null | undefined,
  rowOf: (id: string) => Row | null | undefined,
  max: number,
  startProject?: string | null,
): Array<{ id: string; row: Row }> {
  const out: Array<{ id: string; row: Row }> = [];
  const seen = new Set<string>(own ? [own] : []);
  let from: string | null | undefined = startProject;
  for (let id: string | null = start || null; id && !seen.has(id) && out.length < max; ) {
    seen.add(id);
    const row = rowOf(id);
    if (!row) break;
    if (from !== undefined && s(row.project) !== s(from)) break;
    out.push({ id, row });
    const parent = s((row.parent as Row | null | undefined)?.thread);
    // Parents are followed as they are; an origin only within the project it was opened in.
    from = parent ? undefined : s(row.project);
    id = parent || originThread(row);
  }
  return out;
}

// ── The lineage's rows (UNIFIED_SPEC 7.2, "The lineage"; T6, T7) ─────────────────────────────────────────────────────
// Rows that open: no tree, no Inspect, no Focus, no filter, no breadcrumb. One row for every kind at every depth, the
// same in the panel, the background group and the phone's "Lineage" screen. An ask is no work the thread started: it
// has no row and is never counted.

/** The kinds a row can be, by what the thread started; `up` is a thread above this one, `self` this thread's own row. */
export type LineageKind = "subagent" | "screen" | "helper" | "made" | "discussion" | "consult" | "peer" | "job" | "up" | "self";

/** The 16px outline icon of each kind: a fork for what runs as a thread (a laptop for a sub-agent on the screen). */
export const LINEAGE_ICON: Readonly<Record<LineageKind, string>> = {
  subagent: "i-fork",
  screen: "i-laptop",
  helper: "i-fork",
  made: "i-fork",
  discussion: "i-bubble",
  up: "i-bubble",
  self: "i-bubble",
  consult: "i-users",
  peer: "i-users",
  job: "i-term",
};

/** The key of a state's word: none of them has anything to fill. */
type StateKey = Extract<Key, `thread.note.state.${string}` | `threadBoot.note.state.${string}`>;

/** A table of state words, each in the language the app speaks as it is read, so never read to be kept. */
export const stateWords = (keys: Readonly<Record<string, StateKey>>): Readonly<Record<string, string>> =>
  Object.defineProperties<Record<string, string>>({}, Object.fromEntries(Object.entries(keys).map(([state, key]) => [state, { enumerable: true, get: () => say(key) }])));

/** The thread view's own state words: the only words a row ends in. */
export const ROW_STATE: Readonly<Record<string, string>> = stateWords({
  running: "threadBoot.note.state.running",
  queued: "threadBoot.note.state.queued",
  starting: "threadBoot.note.state.starting",
  done: "threadBoot.note.state.done",
  failed: "threadBoot.note.state.failed",
  stuck: "threadBoot.note.state.stuck",
  stopped: "threadBoot.note.state.stopped",
  stopping: "threadBoot.note.state.stopping",
  timed_out: "threadBoot.note.state.timedOut",
  // A second opinion paused with its session kept for a follow-up (Detachable Ops Phase 3b): settled, so Idle.
  paused: "threadBoot.note.state.paused",
  waiting: "threadBoot.note.state.waiting",
  answered: "threadBoot.note.state.answered",
  sent: "threadBoot.note.state.sent",
  ended: "threadBoot.note.state.ended",
  idle: "threadBoot.note.state.idle",
  settled: "threadBoot.note.state.settled",
});

/** Only these take the fault colour; a live word is in the text colour, a settled one quiet. */
export const FAULT_STATES: ReadonlySet<string> = new Set(["failed", "stuck", "timed_out"]);
const LIVE_STATES: ReadonlySet<string> = new Set(["running", "queued", "starting", "stuck", "stopping", "waiting"]);
export const isLive = (state: string): boolean => LIVE_STATES.has(state);
/** Live and running now (started, stopping): a queued row, one with no reply yet or a stuck one is live without running. */
const RUNNING_STATES: ReadonlySet<string> = new Set(["running", "starting", "stopping"]);
export const isActivelyRunning = (state: string): boolean => RUNNING_STATES.has(state);

/**
 * The word a row ends in, and its tone: none for an idle row (its group's head says "Idle" once), the fault colour for
 * a fault, the text colour while live, and quiet for every other finished state (Done, Stopped, Paused, Answered…), so a
 * finished row under a running one never reads as running.
 */
export function rowStateShown(state: string): { word: string; tone: "bad" | "live" | "quiet" } | null {
  if (state === "idle") return null;
  const word = ROW_STATE[state] ?? ROW_STATE.done!;
  return { word, tone: FAULT_STATES.has(state) ? "bad" : isLive(state) ? "live" : "quiet" };
}

/** What pressing a row does: a link to a thread (or a run inside one), or something shown inside this thread. */
export type LineageTarget =
  | { kind: "thread"; thread: string; project: string | null }
  | { kind: "run"; thread: string; project: string | null; run: string }
  | { kind: "job"; job: string }
  | { kind: "block"; block: string }
  | { kind: "none" };

export interface LineageNode {
  key: string;
  kind: LineageKind;
  /** Line 1: a task or a title, a command (`code`), or a question (`question`). */
  name: string;
  code?: boolean;
  question?: boolean;
  /** Line 2: the kind in words, then who ("Sub-agent, Builder"). */
  who: string;
  state: string;
  /** When it started (the time under the state word), and when it ended. */
  at: number;
  end?: number | null;
  target: LineageTarget;
  /** What it started in turn, as known. */
  children: LineageNode[];
  /** How many rows are under it in all, the ones `children` holds and deeper; at least `children.length`. */
  under: number;
}

const PEER_STATE: Readonly<Record<string, string>> = { waiting: "waiting", answered: "answered", timed_out: "timed_out", sent: "sent", ended: "ended" };

/** A question this thread put to another (`peer_ask`, outgoing), as far as its row in the lineage needs it. */
export interface PeerAskRow {
  key: string;
  at: number;
  peerThread: string;
  peerLabel: string;
  question: string;
  state: string;
  answeredAt: number | null;
}

/**
 * The threads this thread put questions to, each once, in the order asked: the rows the lineage watches, so each
 * question is named by its thread's title and leads to that thread's project. No thread's row is read from whatever
 * the device happens to hold (a screen elsewhere watching it): until it is watched here it may be missing or cut.
 */
export function peerThreadsOf(turns: ReadonlyArray<{ kind: string; blocks?: ReadonlyArray<{ kind: string; direction?: string; peerThread?: string }> }>): string[] {
  const out: string[] = [];
  for (const t of turns) {
    if (t.kind !== "ag") continue;
    for (const b of t.blocks ?? []) if (b.kind === "peer_ask" && b.direction === "outgoing" && b.peerThread && !out.includes(b.peerThread)) out.push(b.peerThread);
  }
  return out;
}

/**
 * A question's row: "Question to" the thread's title once its row is read (the label the ask said until then), and a
 * link to that thread in its own project. `peer`: the asked thread's row, as watched (`peerThreadsOf`).
 */
export function peerNode(b: PeerAskRow, peer: Row | null | undefined): LineageNode {
  const name = (typeof peer?.title === "string" && peer.title) || b.peerLabel || say("threadBoot.note.anotherThread");
  const project = typeof peer?.project === "string" && peer.project ? peer.project : null;
  return {
    key: `peer:${b.key}`,
    kind: "peer",
    name: b.question,
    question: true,
    who: say("threadBoot.lineage.questionTo", { name }),
    state: PEER_STATE[b.state] ?? "sent",
    at: b.at,
    end: b.answeredAt,
    target: b.peerThread ? { kind: "thread", thread: b.peerThread, project } : { kind: "block", block: b.key },
    children: [],
    under: 0,
  };
}

/** Three levels are drawn; a third-level row that started something ends in "N more inside". */
export const LINEAGE_DEPTH = 3;
/** A level shows 8 rows at the top and 4 inside; what failed or is stuck, then what runs, stays in sight up to 12 and 6. */
export const SHOWN_TOP = 8;
export const SHOWN_INSIDE = 4;
export const KEPT_TOP = 12;
export const KEPT_INSIDE = 6;
/** The host width from which the panel sits beside the pane: the pane and the panel together, never the window. */
export const BESIDE = 900;
/** The panel's width beside the pane. */
export const PANEL_WIDTH = 320;
/** Where the member's own choice to keep the panel open is kept on this device (an interface choice, nothing on the wire). */
export const PANEL_KEY = "pill.lineage.open";
/** The lineage read (`threads.index` with `descendant_of`) goes out again at most this often on a watched change. */
export const READ_EVERY_MS = 1000;

/** "N more inside", the one link under a third-level row that started something. */
export const moreInside = (n: number): string => say("threadBoot.lineage.moreInside", { n: String(n) });

/** How many rows a node holds at every depth below it. */
export function underCount(node: Pick<LineageNode, "children" | "under">): number {
  return Math.max(node.under, node.children.reduce((n, c) => n + 1 + underCount(c), 0));
}

/** A row read out as one name: "Run the tests, Sub-agent, Builder, Running". */
export function rowName(node: Pick<LineageNode, "name" | "who" | "state">): string {
  return say("threadBoot.lineage.row", { name: node.name, who: node.who, state: ROW_STATE[node.state] ?? ROW_STATE.done! });
}

/** A branch with something live in it starts open; a settled one starts closed. After that it stays as it was left. */
export function startsOpen(node: Pick<LineageNode, "state" | "children">): boolean {
  return node.children.some((c) => isLive(c.state) || startsOpen(c));
}

/**
 * Which rows of a level are in sight, in the order the thread started them: what failed or is stuck, then what runs,
 * up to `kept` (12 at the top, 6 inside), then the rest in order until the level holds `shown` (8, 4). The rest is
 * behind "Show N more". `all`: the member asked for every row.
 */
export function shownRows<T extends Pick<LineageNode, "state">>(rows: readonly T[], top: boolean, all = false): { rows: T[]; hidden: number } {
  const shown = top ? SHOWN_TOP : SHOWN_INSIDE;
  const kept = top ? KEPT_TOP : KEPT_INSIDE;
  if (all || rows.length <= shown) return { rows: [...rows], hidden: 0 };
  const pick = new Set<number>();
  const take = (pred: (r: T) => boolean, most: number) => {
    rows.forEach((r, i) => {
      if (pick.size < most && !pick.has(i) && pred(r)) pick.add(i);
    });
  };
  take((r) => FAULT_STATES.has(r.state), kept);
  take((r) => isLive(r.state), kept);
  take(() => true, Math.max(shown, 0));
  const out = rows.filter((_, i) => pick.has(i));
  return { rows: out, hidden: rows.length - out.length };
}

/**
 * "Started from here" in two groups: what is live (running, queued, starting, stopping, stuck, no reply yet) as
 * "Running" (or "Active", `lineageGroupName`), and everything else as "Idle". Each keeps the order the thread started them in; the input is not touched.
 */
export function splitLineageNodes<T extends Pick<LineageNode, "state">>(nodes: readonly T[]): { running: T[]; idle: T[] } {
  const running: T[] = [];
  const idle: T[] = [];
  for (const n of nodes) (isLive(n.state) ? running : idle).push(n);
  return { running, idle };
}

/**
 * A group's head word: the live group says "Running" while every row in it runs (or starts, or stops), and "Active" once
 * any only waits (queued, no reply yet, stuck), so a queued row is never said to run; the other group is "Idle".
 */
export function lineageGroupName(key: "running" | "idle", rows: readonly Pick<LineageNode, "state">[]): string {
  if (key === "idle") return say("threadBoot.note.state.idle");
  return rows.every((r) => isActivelyRunning(r.state)) ? say("threadBoot.note.state.running") : say("threadBoot.note.state.active");
}

/** "Started by" of more than four rows shows the first, "Show N more", the last two and the own row. */
export function chainShown<T>(chain: readonly T[], all = false): { first: T[]; hidden: number; last: T[] } {
  if (all || chain.length <= 4) return { first: [...chain], hidden: 0, last: [] };
  return { first: chain.slice(0, 1), hidden: chain.length - 3, last: chain.slice(-2) };
}

/** The words the lineage control is named by: "Lineage", or "Lineage, 6 started" (said, never drawn). */
export function controlName(started: number): string {
  return started > 0 ? say("threadBoot.lineage.started", { n: String(started) }) : say("threadBoot.lineage.title");
}

// ── The panel's one saved choice (ruling 10) ────────────────────────────────────────────────────────────────────────

export type PanelMode = "closed" | "beside" | "over";

/**
 * Where the panel is: closed until opened; beside the pane from `BESIDE` px of host while it is open (saved, or opened
 * for this visit); under that it lies over the pane only when it was opened there for this moment (`visit`), or kept
 * there because the focus was in it when the room went (`held`). A saved choice under `BESIDE` waits, stepped aside.
 * The phone has no panel.
 */
export function panelMode(i: { phone: boolean; host: number; saved: boolean; visit: boolean; held?: boolean }): PanelMode {
  if (i.phone) return "closed";
  if (!i.saved && !i.visit) return "closed";
  if (i.host >= BESIDE) return "beside";
  return i.visit || i.held ? "over" : "closed";
}

/**
 * What a press on the Lineage control (or "Hide lineage") does: opening with room beside the pane saves the choice,
 * when a person pressed (`trusted`); opening without room is for that moment only. Closing beside the pane clears the
 * choice (a person's press only); closing over the pane clears nothing. Returns the next `saved` and `visit`.
 */
export function pressPanel(i: { mode: PanelMode; host: number; saved: boolean; trusted: boolean }): { saved: boolean; visit: boolean } {
  if (i.mode === "closed") {
    if (i.host >= BESIDE) return i.trusted ? { saved: true, visit: false } : { saved: i.saved, visit: true };
    return { saved: i.saved, visit: true };
  }
  if (i.mode === "beside") return { saved: i.trusted ? false : i.saved, visit: false };
  return { saved: i.saved, visit: false };
}

// ── The lineage read (T7): what is under a thread, at any depth ─────────────────────────────────────────────────────

/** One thread of `threads.index`, as the lineage needs it. */
export interface IndexThread {
  thread: string;
  parent: string | null;
  title: string;
  role: string;
  state: string;
  status: string;
  project: string | null;
  parentAs: string | null;
  depth: number;
  at: number;
}

/** An entry of `threads.index`'s answer, read loosely: a field the hub leaves out reads as nothing. */
export function indexThread(e: unknown): IndexThread | null {
  const r = (e ?? {}) as Record<string, unknown>;
  const id = s(r.thread);
  if (!id) return null;
  const lin = (r.lineage ?? {}) as Record<string, unknown>;
  const cur = (r.current ?? {}) as Record<string, unknown>;
  const role = (r.role ?? {}) as Record<string, unknown>;
  return {
    thread: id,
    parent: s(lin.parent) || null,
    title: s(cur.title),
    role: s(role.name),
    state: s(r.state),
    status: s(r.status),
    project: s(r.project) || null,
    parentAs: s(lin.parent_as) || null,
    depth: Number(lin.depth) || 0,
    at: Number(r.registered_at) || 0,
  };
}

/** A thread's state as a row says it: running, queued, settled, done or idle. */
export function indexState(t: Pick<IndexThread, "state" | "status">): string {
  if (t.state === "archived") return "settled";
  if (t.state === "running") return "running";
  if (t.state === "queued") return "queued";
  if (t.status === "working") return "running";
  if (t.status === "finished") return "done";
  return "idle";
}

/** The threads under each thread, by its id, in the order they were started. */
export function childrenByParent(under: readonly IndexThread[]): Map<string, IndexThread[]> {
  const out = new Map<string, IndexThread[]>();
  for (const t of under) {
    if (!t.parent) continue;
    const list = out.get(t.parent) ?? [];
    list.push(t);
    out.set(t.parent, list);
  }
  for (const list of out.values()) list.sort((a, b) => a.at - b.at);
  return out;
}

/** How many threads are under `id` at any depth, by the read; a loop is cut where it closes. */
export function countUnder(id: string, kids: ReadonlyMap<string, readonly IndexThread[]>, seen: Set<string> = new Set()): number {
  if (seen.has(id)) return 0;
  seen.add(id);
  let n = 0;
  for (const k of kids.get(id) ?? []) n += 1 + countUnder(k.thread, kids, seen);
  return n;
}

/** What a thread under another is to it, in words: its helper, a fork of it (`thread.fork`), or a thread for a role. */
export function threadWho(parentAs: string | null | undefined, role: string | null | undefined): string {
  if (parentAs === "helper") return say("threadBoot.note.helperThread");
  if (parentAs === "fork") return say("threadBoot.note.forkedThread");
  return role ? say("threadBoot.note.roleThread", { role }) : say("threadBoot.note.otherRoleThread");
}

/**
 * A thread row's node with what is under it from the read: up to `LINEAGE_DEPTH` levels drawn from `depth`, the rest
 * counted (`under`), so "N more inside" is right for levels never opened.
 */
export function threadNode(t: IndexThread, kids: ReadonlyMap<string, readonly IndexThread[]>, depth: number, seen: Set<string> = new Set()): LineageNode {
  seen.add(t.thread);
  const helper = t.parentAs === "helper";
  const children = depth < LINEAGE_DEPTH ? (kids.get(t.thread) ?? []).filter((k) => !seen.has(k.thread)).map((k) => threadNode(k, kids, depth + 1, seen)) : [];
  return {
    key: `thr:${t.thread}`,
    kind: helper ? "helper" : "made",
    name: t.title || t.role || say("threadBoot.note.newThread"),
    who: threadWho(t.parentAs, t.role),
    state: indexState(t),
    at: t.at,
    target: { kind: "thread", thread: t.thread, project: t.project },
    children,
    under: countUnder(t.thread, kids),
  };
}

/** A harness sub-agent's run as a row, its runs under it; `thread` opens it at `…/in/<run>`. */
export function runNode(run: { id?: string | null; task: string; model: string | null; state?: string | null; children?: unknown[] }, key: string, thread: string, project: string | null, at: number, state: string, depth: number, who = say("threadBoot.note.subAgent"), screen = false): LineageNode {
  type R = { id?: string | null; task: string; model: string | null; state?: string | null; children?: R[] };
  const r = run as R;
  const kids = (r.children ?? []) as R[];
  const children = depth < LINEAGE_DEPTH ? kids.map((k, i) => runNode(k, `${key}/${k.id ?? i}`, thread, project, at, runState(k), depth + 1)) : [];
  const deep = (x: R, d: number): number => (d > 12 ? 0 : (x.children ?? []).reduce((n, c) => n + 1 + deep(c, d + 1), 0));
  return {
    key,
    kind: screen ? "screen" : "subagent",
    name: r.task || say("threadBoot.note.subAgent"),
    who: r.model ? say("threadBoot.note.pair", { a: who, b: r.model }) : who,
    state,
    at,
    target: r.id ? { kind: "run", thread, project, run: r.id } : { kind: "none" },
    children,
    under: deep(r, 0),
  };
}

/** A run's state, as the node said it: running, queued, failed, else done. */
export function runState(run: { state?: string | null }): string {
  const v = s(run.state);
  return v === "running" || v === "queued" || v === "failed" || v === "stopped" ? v : "done";
}
