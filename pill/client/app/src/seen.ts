// What the member has seen of Needs you, by revision.
// The record keeps one mark a list (`member.seen {list, rev}`, a `seen` row
// with `list`): everything at or before it is seen on every device. The
// screens look one place at a time (Home, or a project), so this device
// also keeps where each place was last looked at; the record's mark moves
// up to the oldest change still unread anywhere, so another device starts
// where every place has been seen, never past something that was not.

import { createMemo, createSignal } from "solid-js";
import type { Accessor } from "solid-js";
import type { Picks, Row } from "@pill/sync";
import { send, status, usePicks, useRows } from "./sync";
import { runsNow } from "./shell/grouping";
import { str } from "./ui";

export type List = "needs_you";

const KEY = "pill.seen.rev";

type Marks = Record<List, Record<string, number>>;

function load(): Marks {
  try {
    // An older device may still keep other lists' marks here (What changed's): only the lists there are now are read.
    const m = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Marks> | null;
    const needs = m && typeof m === "object" ? m.needs_you : undefined;
    return { needs_you: needs && typeof needs === "object" ? needs : {} };
  } catch {
    return { needs_you: {} };
  }
}

const [here, setHere] = createSignal<Marks>(load(), { ownedWrite: true });
/**
 * The marks as last written, read at once: a signal read in the same task as its write still says what it was
 * (Solid 2), so two looks in one task built on `here()` would each drop the other's place. Drawn from `here()`.
 */
let hereNow: Marks = here();

/** A row's revision, for seen marks: when it reached the list (`surfaced_rev` on an ask, else `created_rev`, else `rev`). */
export const madeAt = (r: Row) => Number(r.surfaced_rev ?? r.created_rev ?? r.rev ?? 0);

export interface Seen {
  /** The record's mark for a list: the member has seen everything up to it, on every device. */
  mark(list: List): number;
  /** What was seen in a place (`null`: Home): the record's mark, or later where this device looked. */
  seen(list: List, project: string | null): number;
  /**
   * The member looked at a place's list now. `rows` is every row of the list
   * with the place it is in, so the record's mark can move up to the oldest
   * one still unread anywhere.
   */
  look(list: List, project: string | null, rows: Array<{ row: Row; project: string | null }>): void;
}

export function makeSeen(): Seen {
  const rows = useRows("seen", () => ({ kind: "seen", where: { "row.kind": "workspace" } }));
  const marks = createMemo(() => {
    const out: Record<string, number> = {};
    for (const r of rows()) if (r.list) out[str(r.list)] = Math.max(out[str(r.list)] ?? 0, Number(r.seen_rev ?? 0));
    return out;
  });
  const mark = (list: List) => marks()[list] ?? 0;
  const seen = (list: List, project: string | null) => Math.max(mark(list), here()[list][project ?? ""] ?? 0);
  const look = (list: List, project: string | null, all: Array<{ row: Row; project: string | null }>) => {
    const rev = status()?.rev ?? 0;
    if (!rev) return;
    const next = { ...hereNow, [list]: { ...hereNow[list], [project ?? ""]: rev } };
    hereNow = next;
    setHere(next);
    localStorage.setItem(KEY, JSON.stringify(next));
    // The record's mark: up to just before the oldest row still unread in any place. Read from the marks just written,
    // never `here()`: a signal read in the same task still says what it was (Solid 2), and this place's rows, seen now,
    // would hold the record's mark below them.
    const seenNow = (project: string | null) => Math.max(mark(list), next[list][project ?? ""] ?? 0);
    let upTo = rev;
    for (const x of all) {
      const at = madeAt(x.row);
      if (at > seenNow(x.project)) upTo = Math.min(upTo, at - 1);
    }
    if (upTo > mark(list)) send("member.seen", { list, rev: upTo });
  };
  return { mark, seen, look };
}

/** A row unread in its place. */
export function unread(s: Seen, list: List, row: Row, project: string | null): boolean {
  return madeAt(row) > s.seen(list, project);
}

// What the member has read of each thread, for the weight its name has in the column (never a dot). A thread is read
// up to its last line (`last_at`) and its last turn's end (`last_turn.at`) as they stood when it was last on screen.
// This device keeps that mark as it reads, so a click shows read at once; the hub keeps one too (`thread.seen`, its
// `at`), so another device starts where this one left off. A thread neither has a mark for is read up to when this
// device first kept marks: an old workspace does not open with every thread unread.

/** How much of a thread the member has read, from lightest to heaviest. */
export type Reading = "read" | "running" | "running-new" | "new";

/**
 * What was read of a thread: its last line's time and its last turn's end, as they were when it was read. `unread`: the
 * member marked it unread (a row swiped right, `markThreadUnread`): it weighs as new until it is next read.
 */
export interface ThreadMark {
  line: number;
  ended: number;
  unread?: boolean;
}

const THREADS_KEY = "pill.seen.threads";
/** The most marks this device keeps: the threads read last. */
const THREADS_KEPT = 500;

interface ThreadMarks {
  base: number;
  at: Record<string, ThreadMark>;
}

function loadThreads(): ThreadMarks {
  try {
    const m = JSON.parse(localStorage.getItem(THREADS_KEY) ?? "null") as Partial<ThreadMarks> | null;
    if (m && typeof m.base === "number") return { base: m.base, at: m.at ?? {} };
  } catch {
    // A mark that does not read is started again.
  }
  const fresh = { base: Date.now(), at: {} };
  try {
    localStorage.setItem(THREADS_KEY, JSON.stringify(fresh));
  } catch {
    // No storage: marks last as long as the page.
  }
  return fresh;
}

const [threadMarks, setThreadMarks] = createSignal<ThreadMarks>(loadThreads(), { ownedWrite: true });

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0);
const lineOf = (t: Row): number => num(t.last_at);
/** Its last turn's end: from a whole row, or from a list snapshot (`usePicks`, the dotted path its key). */
const endedOf = (t: Row): number => num(t["last_turn.at"] ?? (t.last_turn as Row | null | undefined)?.at);
/** It runs a turn now: one waiting in the queue for a slot is not running (the sidebar marks it apart). */
export const runningOf = (t: Row): boolean => runsNow(t);

/**
 * How much of a thread is read. On screen it is read. Running, it is `running` while every line is read, and
 * `running-new` once a line came that was not; between turns, `new` once a turn ended (or a line came) since it was
 * read.
 */
export function readingOf(t: Row, mark: ThreadMark, onScreen: boolean): Reading {
  if (onScreen) return "read";
  // Marked unread by the member: new (or running with something new) until it is read again.
  const fresh = mark.unread === true || lineOf(t) > mark.line;
  if (runningOf(t)) return fresh ? "running-new" : "running";
  return fresh || endedOf(t) > mark.ended ? "new" : "read";
}

/** What `readingOf` reads of a thread, for a list snapshot (`usePicks`) that weighs threads without watching each row. */
export const READING_PICK_FIELDS = ["state", "turn", "last_at", "last_turn.at"];

/**
 * The heaviest unread reading among `keys` not drawn (`shown`): `new` over `running-new`, or `null` when every one
 * left out is read (or runs with every line read). A key with no snapshot yet counts as read.
 */
export function hiddenThreadsReading(
  keys: readonly string[],
  shown: readonly string[],
  picked: Readonly<Record<string, Row>>,
  readingOfKey: (id: string, row: Row) => Reading,
): "new" | "running-new" | null {
  if (keys.length <= shown.length) return null;
  const visible = new Set(shown);
  let best: "new" | "running-new" | null = null;
  for (const k of keys) {
    if (visible.has(k)) continue;
    const row = picked[k];
    if (!row) continue;
    const r = readingOfKey(k, row);
    if (r === "new") return "new";
    if (r === "running-new") best = "running-new";
  }
  return best;
}

/**
 * How many of `keys` not drawn (`shown`) are unread: read `new` or `running-new`, as `hiddenThreadsReading` weighs
 * them. A key with no snapshot yet counts as read; a key drawn, or named twice, counts once at most.
 */
export function hiddenThreadsUnreadCount(
  keys: readonly string[],
  shown: readonly string[],
  picked: Readonly<Record<string, Row>>,
  readingOfKey: (id: string, row: Row) => Reading,
): number {
  if (keys.length <= shown.length) return 0;
  const visible = new Set(shown);
  const counted = new Set<string>();
  for (const k of keys) {
    if (visible.has(k) || counted.has(k)) continue;
    const row = picked[k];
    if (!row) continue;
    const r = readingOfKey(k, row);
    if (r === "new" || r === "running-new") counted.add(k);
  }
  return counted.size;
}

/** How long a mark waits to be kept: a running thread on screen moves its mark at every line. */
const SAVE_AFTER_MS = 1500;
let saving: ReturnType<typeof setTimeout> | null = null;

/** Keeps the marks now: the most recently read `THREADS_KEPT`, the oldest let go. */
function saveThreads(): void {
  if (saving) clearTimeout(saving);
  saving = null;
  const m = threadMarksNow;
  // An object keeps the order its keys were put in, and a mark read again is put in last.
  const keys = Object.keys(m.at);
  const at: Record<string, ThreadMark> = {};
  for (const k of keys.slice(Math.max(0, keys.length - THREADS_KEPT))) at[k] = m.at[k]!;
  try {
    localStorage.setItem(THREADS_KEY, JSON.stringify({ base: m.base, at }));
  } catch {
    // No storage: the marks last as long as the page.
  }
}

// Kept before the page goes: hidden (another app, the tab in the background) or closed.
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && saving && saveThreads());
  window.addEventListener("pagehide", () => saving && saveThreads());
}

/**
 * The marks as last written, read at once: a signal read in the same task as its write still says what it was (Solid 2),
 * so a mark made unread and then read in one task would each drop the other. Drawn from `threadMarks()`.
 */
let threadMarksNow: ThreadMarks = threadMarks();
function putThreadMarks(next: ThreadMarks): void {
  threadMarksNow = next;
  setThreadMarks(next);
}

/** The thread was on screen with this row: read up to it at once, kept a moment later. A mark made unread is let go. */
export function readThread(id: string, t: Row): void {
  const line = lineOf(t);
  const ended = endedOf(t);
  const was = threadMarksNow;
  const old = was.at[id];
  if (old && !old.unread && old.line >= line && old.ended >= ended) return;
  const at = { ...was.at };
  delete at[id];
  at[id] = { line: Math.max(line, old?.line ?? 0), ended: Math.max(ended, old?.ended ?? 0) };
  putThreadMarks({ base: was.base, at });
  saving ??= setTimeout(saveThreads, SAVE_AFTER_MS);
}

/**
 * The member marks a thread unread (its row swiped right, Unread): it weighs as new wherever it is listed, on this
 * device, until it is next read (`readThread`, opened or marked read). Kept at once, so a reload keeps it.
 */
export function markThreadUnread(id: string, t?: Row): void {
  if (!id) return;
  const was = threadMarksNow;
  const old = was.at[id];
  if (old?.unread) return;
  const at = { ...was.at };
  delete at[id];
  // What was read stays as it was (or as the row stands now, for a thread never read here): only the mark is new.
  at[id] = { line: old?.line ?? (t ? lineOf(t) : 0), ended: old?.ended ?? (t ? endedOf(t) : 0), unread: true };
  putThreadMarks({ base: was.base, at });
  saveThreads();
}

/** Whether the member marked a thread unread and has not read it since. Reactive. */
export function isMarkedUnread(id: string): boolean {
  // Watched through the signal, read from the marks as last written: a mark made a moment ago in this task counts.
  threadMarks();
  return threadMarksNow.at[id]?.unread === true;
}

/** Tells the hub the member has seen the thread now, for their other devices. */
export function tellHubSeen(id: string): void {
  const rev = status()?.rev ?? 0;
  if (id && rev) void send("thread.seen", { thread: id, rev });
}

/**
 * When the hub last heard each thread was seen, by thread: from the `seen` list's keys (`<member>:thread:<thread>`)
 * and their `at`, never a subscription per row (one row for every thread ever opened).
 */
export function hubSeenAt(picks: Picks): Map<string, number> {
  const out = new Map<string, number>();
  for (const key of picks.keys) {
    const at = key.indexOf(":thread:");
    if (at < 0) continue;
    const id = key.slice(at + ":thread:".length);
    if (id) out.set(id, Math.max(out.get(id) ?? 0, num(picks.picked[key]?.at)));
  }
  return out;
}

/**
 * What is read of a thread: this device's own mark, never below the floor, which is the later of when this device
 * started keeping marks (`base`) and when the hub heard it was last seen (`hub`, from any device).
 */
export function markOf(base: number, hub: number | undefined, own: ThreadMark | undefined): ThreadMark {
  const floor = Math.max(base, hub ?? 0);
  const mark: ThreadMark = { line: Math.max(floor, own?.line ?? 0), ended: Math.max(floor, own?.ended ?? 0) };
  // Marked unread on this device: it stays so whatever the floor says, until it is read here again.
  if (own?.unread) mark.unread = true;
  return mark;
}

/** How much of each thread is read: this device's mark, the hub's, or when this device started keeping marks. */
export function useThreadReading(): (id: string, t: Row, onScreen: boolean) => Reading {
  const picks = usePicks(() => ({ kind: "seen", where: { "row.kind": "thread" } }), ["at"]);
  const hub = createMemo(() => hubSeenAt(picks()));
  return (id, t, onScreen) => {
    const m = threadMarks();
    return readingOf(t, markOf(m.base, hub().get(id), m.at[id]), onScreen);
  };
}

export type { Accessor };
