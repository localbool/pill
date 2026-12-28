// What the Home Screen and Lock Screen widgets draw (Wave N7b, wiki `ux/widgets`): one small JSON snapshot the app
// writes for iOS (its App Group) and Android (the app's no-backup files), read by the widgets without the app running.
// Pure: the shell (`shell/widgetSync.ts`) hands it the rows; the tests run it as it is.
//
// Never a secret, a token or a message's words: counts, titles, names and times. Every string is trimmed and capped,
// every id checked against the links' alphabet, every list capped, so the natives (which check it all again,
// `pill/mobile/test-vectors/widget-vectors.json`) never meet anything larger or stranger than this writes.

import type { Row } from "@pill/sync";
import { SAFE_ID } from "./deepLink";
import "../i18n/catalogs/en/platform";
import { t as tr } from "../i18n/t";

/** The one version the widgets read; any other is no snapshot at all. */
export const WIDGET_SNAPSHOT_VERSION = 1;
/** The longest string kept: a longer one ends in an ellipsis at this length. */
export const WIDGET_TEXT_MOST = 120;
export const WIDGET_ASKS_MOST = 12;
export const WIDGET_THREADS_MOST = 12;
export const WIDGET_LANES_MOST = 24;
export const WIDGET_PROJECTS_MOST = 50;
const COUNT_MOST = 1_000_000;

/** The project glyphs a widget can draw (`GLYPH_DRAWINGS` in `ui.tsx`, the natives' generated assets). */
export const WIDGET_GLYPHS: ReadonlySet<string> = new Set([
  "anchor", "arrows", "shield", "house", "folder", "server", "laptop", "page", "gear", "star", "heart",
  "bolt", "flag", "book", "box", "chart", "code", "bag", "leaf", "mountain", "briefcase", "calendar",
]);

export interface WidgetAsk {
  id: string;
  title: string;
  projectId?: string;
  projectName?: string;
  projectIcon?: string;
  roleName?: string;
  raisedAt: number;
  blocking: boolean;
}

export interface WidgetLane {
  /** `""` for Home, outside any project. */
  projectId: string;
  projectName: string;
  projectIcon?: string;
  count: number;
}

export interface WidgetThread {
  id: string;
  title: string;
  projectId?: string;
  projectName?: string;
  projectIcon?: string;
  roleName?: string;
  startedAt: number;
  /** A project's thread, which the app calls a discussion (its link is `pill://discussion/…`). */
  isDiscussion: boolean;
}

export interface WidgetSnapshot {
  v: 1;
  paired: boolean;
  /**
   * The App lock is on: every title and name is blanked here (`redactWidgetSnapshot`) and the widgets draw them as the
   * locked bars, so nothing the lock keeps behind it shows on the Home or Lock Screen. Counts and times stay.
   */
  redacted: boolean;
  updatedAt: number;
  inbox: { waitingCount: number; blockingCount: number; noticesCount: number; asks: WidgetAsk[] };
  running: { runningCount: number; queuedCount: number; byProject: WidgetLane[]; threads: WidgetThread[] };
  capture: { defaultProjectId: string | null; assistantName: string; projects: Array<{ id: string; name: string; icon?: string }> };
}

/** What the shell reads from the device's copy for a snapshot. */
export interface WidgetInputs {
  paired: boolean;
  now: number;
  /** The Inbox's count, as the Dock says it (`inboxCounts`): open asks but a channel's, and open access requests. */
  waiting: number;
  /** The open asks the Inbox lists (never one from a channel's thread), any order. */
  asks: readonly Row[];
  /** Notices still listed (`listedNotice`), counted. */
  notices: number;
  /** Threads running or waiting in the queue, as the copy holds them. */
  threads: readonly Row[];
  /** The projects, in the app's order (rank). */
  projects: readonly Row[];
  /** The thread each ask was raised in, by id. */
  askThreads: ReadonlyMap<string, Row>;
  /** The project an ask is in (`""` outside any). */
  projectOf: (ask: Row) => string;
  roles: ReadonlyMap<string, Row>;
  /** The project the member last worked in on this device, if any (Quick capture's default). */
  recentProject?: string | null;
  /** The App lock is on (`appLockOn`): written redacted. */
  locked?: boolean;
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** A string as a widget keeps it: trimmed, at most `WIDGET_TEXT_MOST` long (the last kept place an ellipsis). */
export function widgetText(v: unknown): string {
  const s = str(v).trim();
  return s.length > WIDGET_TEXT_MOST ? `${s.slice(0, WIDGET_TEXT_MOST - 1)}\u2026` : s;
}

/** A count as a widget keeps it: a whole number from 0 to a million. */
export function widgetCount(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.min(COUNT_MOST, Math.max(0, Math.floor(v))) : 0;
}

const safeId = (v: unknown): string | undefined => {
  const s = str(v);
  return SAFE_ID.test(s) ? s : undefined;
};

/** A project's glyph's name when a widget can draw it; else none, and the widget draws its first letter. */
export function widgetGlyph(icon: unknown): string | undefined {
  const i = icon as { kind?: unknown; glyph?: unknown } | null | undefined;
  return i && typeof i === "object" && i.kind === "glyph" && typeof i.glyph === "string" && WIDGET_GLYPHS.has(i.glyph) ? i.glyph : undefined;
}

const capName = (s: string): string => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

/** Whether an ask holds work up (`blocks` in `asks/focusQueue.ts`): something waits behind it, or it says it blocks. */
const blocking = (a: Row): boolean => Number(a.behind ?? 0) > 0 || !!a.blocking;

/** A turn of it runs now (`runsNow` in `shell/grouping.ts`): one waiting in the queue for a slot does not. */
const runsNow = (t: Row): boolean => t.state === "running" || (!!t.turn && t.state !== "queued");

const optional = <K extends string, V>(key: K, v: V | undefined | ""): { [P in K]?: V } => (v === undefined || v === "" ? {} : ({ [key]: v } as { [P in K]?: V }));

/** The snapshot for the widgets, from the device's copy. */
export function buildWidgetSnapshot(i: WidgetInputs): WidgetSnapshot {
  const projects = new Map(i.projects.map((p) => [str(p.id), p]));
  const open = i.projects.filter((p) => str(p.state) !== "archived" && safeId(p.id));
  const projectBits = (id: string) => {
    const p = id ? projects.get(id) : undefined;
    return { ...optional("projectId", safeId(id)), ...optional("projectName", p ? widgetText(p.name) || tr("platform.widget.project") : undefined), ...optional("projectIcon", widgetGlyph(p?.icon)) };
  };
  const roleName = (thread: Row | undefined, project: string): string | undefined => {
    const role = thread && str(thread.role) ? i.roles.get(str(thread.role)) : undefined;
    // As the app's ask toast says who asked: the thread's role, or Hive in a project.
    return widgetText(capName(str(role?.name))) || (project ? "Hive" : undefined);
  };

  const raisedAt = (a: Row) => num((a.raised as Row | undefined)?.at) || num(a.surfaced_at);
  const asks = i.asks
    .filter((a) => safeId(a.id))
    .map((a) => ({ a, blocking: blocking(a), at: raisedAt(a) }))
    // Blocking, then the rest; newest first in each (the Inbox's own order).
    .sort((x, y) => Number(y.blocking) - Number(x.blocking) || y.at - x.at);
  const askEntries: WidgetAsk[] = asks.slice(0, WIDGET_ASKS_MOST).map(({ a, blocking: b, at }) => {
    const project = i.projectOf(a);
    return {
      id: str(a.id),
      title: widgetText(a.title) || tr("platform.widget.ask"),
      ...projectBits(project),
      ...optional("roleName", roleName(i.askThreads.get(str(a.thread)), project)),
      raisedAt: at,
      blocking: b,
    };
  });

  const running = i.threads.filter((t) => safeId(t.id) && runsNow(t));
  const queued = i.threads.filter((t) => safeId(t.id) && !runsNow(t) && t.state === "queued");
  const lanes = new Map<string, number>();
  for (const t of running) lanes.set(str(t.project), (lanes.get(str(t.project)) ?? 0) + 1);
  const laneName = (id: string) => (id ? widgetText(projects.get(id)?.name) || tr("platform.widget.project") : tr("platform.widget.home"));
  const byProject: WidgetLane[] = [...lanes]
    .filter(([id]) => id === "" || safeId(id))
    .map(([id, count]) => ({ projectId: id, projectName: laneName(id), ...optional("projectIcon", widgetGlyph(projects.get(id)?.icon)), count }))
    .sort((x, y) => y.count - x.count || x.projectName.localeCompare(y.projectName))
    .slice(0, WIDGET_LANES_MOST);
  const startedAt = (t: Row) => num(t.running_since) || num(t.last_at);
  const threads: WidgetThread[] = [...running]
    .sort((x, y) => startedAt(y) - startedAt(x))
    .slice(0, WIDGET_THREADS_MOST)
    .map((t) => {
      const project = str(t.project);
      return {
        id: str(t.id),
        title: widgetText(t.title) || tr("platform.widget.newThread"),
        ...projectBits(project),
        ...optional("roleName", roleName(t, project)),
        startedAt: startedAt(t),
        isDiscussion: !!safeId(project),
      };
    });

  const captureProjects = open.slice(0, WIDGET_PROJECTS_MOST).map((p) => ({ id: str(p.id), name: widgetText(p.name) || tr("platform.widget.project"), ...optional("icon", widgetGlyph(p.icon)) }));
  const recent = i.recentProject && captureProjects.some((p) => p.id === i.recentProject) ? i.recentProject : null;

  const built: WidgetSnapshot = {
    v: WIDGET_SNAPSHOT_VERSION,
    paired: i.paired,
    redacted: false,
    updatedAt: Math.max(0, Math.floor(i.now)),
    inbox: { waitingCount: widgetCount(i.waiting), blockingCount: widgetCount(asks.filter((x) => x.blocking).length), noticesCount: widgetCount(i.notices), asks: askEntries },
    running: { runningCount: widgetCount(running.length), queuedCount: widgetCount(queued.length), byProject, threads },
    capture: { defaultProjectId: recent ?? captureProjects[0]?.id ?? null, assistantName: tr("platform.widget.assistant"), projects: captureProjects },
  };
  return i.locked ? redactWidgetSnapshot(built) : built;
}

/**
 * The snapshot with every title and name blanked, for the App lock: what waits, how much and since when stay (counts,
 * times, which asks block, ids for the taps), never what they are about. Glyphs go too: a project's mark names it.
 */
export function redactWidgetSnapshot(s: WidgetSnapshot): WidgetSnapshot {
  const bare = <T extends { projectName?: string; projectIcon?: string; roleName?: string }>(x: T): T => {
    const out = { ...x };
    delete out.projectName;
    delete out.projectIcon;
    delete out.roleName;
    return out;
  };
  return {
    ...s,
    redacted: true,
    inbox: { ...s.inbox, asks: s.inbox.asks.map((a) => ({ ...bare(a), title: "" })) },
    running: {
      ...s.running,
      byProject: s.running.byProject.map((l) => ({ projectId: l.projectId, projectName: "", count: l.count })),
      threads: s.running.threads.map((t) => ({ ...bare(t), title: "" })),
    },
    capture: { ...s.capture, projects: s.capture.projects.map((p) => ({ id: p.id, name: "" })) },
  };
}

/**
 * The snapshot as written, without `updatedAt`: two snapshots that say the same are written once (`shell/widgetSync`).
 * Times still change it (an ask's age is the widget's to work out from `raisedAt`, so they move only when rows do).
 */
export function widgetSnapshotKey(s: WidgetSnapshot): string {
  return JSON.stringify({ ...s, updatedAt: 0 });
}

/** How long the rows must settle before a snapshot is written, and the longest a stream of changes may hold one back. */
export const WIDGET_SETTLE_MS = 300;
export const WIDGET_MAX_WAIT_MS = 2_000;

export interface WidgetTimers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
  now(): number;
}

/**
 * Writes snapshots to the app: a change waits for the rows to settle (300 ms), but never more than 2 s behind the
 * first change it holds; the same snapshot is written once. `away` (the app going to the back) writes at once, and
 * always, stamped now: the widgets read `updatedAt` as the app's heartbeat (Android stops its minute refresh an hour
 * after it), so it must move even when nothing else did. `end` (the widgets cleared: sign-out, Sign in again) is final
 * for the page's life: what it held is dropped and nothing is written again, whatever comes after.
 */
export function createWidgetPublisher(send: (json: string) => Promise<boolean>, timers: WidgetTimers) {
  let written = "";
  let pending: WidgetSnapshot | null = null;
  let latest: WidgetSnapshot | null = null;
  let settle: unknown = null;
  let most: unknown = null;
  let ended = false;
  const stop = () => {
    if (settle !== null) timers.clear(settle);
    if (most !== null) timers.clear(most);
    settle = most = null;
  };
  const write = (s: WidgetSnapshot, force: boolean) => {
    if (ended) return;
    const key = widgetSnapshotKey(s);
    if (!force && key === written) return;
    written = key;
    void send(JSON.stringify(s)).then(
      // Refused: tried again with the next change rather than taken as written.
      (ok) => {
        if (!ok && written === key) written = "";
      },
      () => {
        if (written === key) written = "";
      },
    );
  };
  const flush = () => {
    stop();
    const s = pending;
    pending = null;
    if (s) write(s, false);
  };
  return {
    /** A new snapshot from the rows. */
    changed(s: WidgetSnapshot) {
      if (ended) return;
      pending = latest = s;
      if (settle !== null) timers.clear(settle);
      settle = timers.set(flush, WIDGET_SETTLE_MS);
      if (most === null) most = timers.set(flush, WIDGET_MAX_WAIT_MS);
    },
    /** The app goes to the back: the newest snapshot, written now and stamped now, whatever was written before. */
    away() {
      stop();
      pending = null;
      if (latest && !ended) write({ ...latest, updatedAt: Math.max(0, Math.floor(timers.now())) }, true);
    },
    /** Whatever is held, written now (the runtime stopping). */
    flush,
    /** The widgets were cleared: drop everything held, and never write again. */
    end() {
      ended = true;
      stop();
      pending = latest = null;
    },
  };
}
