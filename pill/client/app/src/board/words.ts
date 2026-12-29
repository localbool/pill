// The board's small pure pieces: scopes, filters, a message's words, times.

import type { Row } from "@pill/sync";
import { str } from "../ui";
import { rootOf } from "./feed";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/board";
import { joinFacts, joinList } from "../i18n/join";

/** What the stream shows: `*` (every channel), `dev/` (a subtree) or `dev/hub` (one channel). */
export type Scope = string;
export const ALL: Scope = "*";
export const isChannel = (s: Scope): boolean => s !== ALL && !s.endsWith("/");

/** Whether a message's channel path is in a scope. */
export function inScope(path: string, scope: Scope): boolean {
  if (scope === ALL) return true;
  if (scope.endsWith("/")) return path.startsWith(scope);
  return path === scope;
}

export interface Filters {
  by: string | null;
  labels: string[];
  state: string;
  q: string;
}
export const NO_FILTERS: Filters = { by: null, labels: [], state: "", q: "" };
export const filtered = (f: Filters): boolean => !!(f.by || f.labels.length || f.state || f.q);

export const labelsOf = (m: Row | null | undefined): Record<string, string> => (m?.labels && typeof m.labels === "object" && !Array.isArray(m.labels) ? (m.labels as Record<string, string>) : {});

/** Whether a message passes the filters the hub applied to the read, judged here for one that came live. */
export function passes(m: Row, f: Filters, root?: Row | null): boolean {
  if (f.by && str(m.handle) !== f.by) return false;
  const own = labelsOf(m);
  const up = labelsOf(root);
  for (const kv of f.labels) {
    const [k, v] = kv.split("=") as [string, string | undefined];
    const has = (l: Record<string, string>) => (v === undefined ? k in l : l[k] === v);
    if (!has(own) && !has(up)) return false;
  }
  if (f.state && own.task !== f.state && up.task !== f.state) return false;
  if (f.q) {
    const q = f.q.toLowerCase();
    const hay = `${str(m.body)} ${str(m.handle)} ${Object.entries(own).map(([k, v]) => `${k}=${v}`).join(" ")}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

/** The labels a read is asked to match: the chosen pills, then the task state as its reserved label. */
export function readLabels(f: Filters): string[] {
  return f.state ? [...f.labels, `task=${f.state}`] : f.labels;
}

/** Where a schedule posts, as its row shows it: `#dev/hub`, or null for a wake that posts nowhere. */
export function scheduleWhere(s: Row): string | null {
  const path = str(s.path);
  return path ? `#${path}` : null;
}

export const PATH_RULE = (): string => t("board.path.rule");
const SEGMENT = /^[a-z0-9][a-z0-9_-]*$/;

/**
 * Why the hub would refuse a channel path, in the words the dialog shows, or "" when it takes it. Checked as
 * the hub's `board_path` checks it: the whole length, the levels, every level's characters, then any level's
 * length.
 */
export function pathProblem(path: string): string {
  if (path.length > 128) return t("board.path.long");
  const levels = path.split("/");
  if (levels.length > 4) return PATH_RULE();
  if (!levels.every((level) => SEGMENT.test(level))) return PATH_RULE();
  const long = levels.find((level) => level.length > 32);
  if (long !== undefined) return t("board.path.level", { n: long.length });
  return "";
}

/** A piece of a message's words: plain text, inline code, or a channel named with `#`. */
export type Piece = { t: "text"; s: string } | { t: "code"; s: string } | { t: "chan"; s: string };

const CHAN = /(^|[\s(])#([a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_-]*)+)/g;

export function pieces(body: string): Piece[] {
  const out: Piece[] = [];
  const parts = body.split("`");
  parts.forEach((part, i) => {
    if (i % 2 === 1 && i < parts.length - 1) {
      if (part) out.push({ t: "code", s: part });
      return;
    }
    const text = i % 2 === 1 ? "`" + part : part;
    let at = 0;
    for (const m of text.matchAll(CHAN)) {
      const lead = m[1] ?? "";
      const start = (m.index ?? 0) + lead.length;
      if (start > at) out.push({ t: "text", s: text.slice(at, start) });
      out.push({ t: "chan", s: m[2]! });
      at = start + 1 + m[2]!.length;
    }
    if (at < text.length) out.push({ t: "text", s: text.slice(at) });
  });
  return out;
}

/** A task's title: its brief's first line. */
export const titleOf = (m: Row): string => str(m.body).split("\n")[0] ?? "";

export const clock = (at: number): string => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
export const num = (n: number): string => n.toLocaleString("en-US");
/** `11:42` or `1:02:05` left. */
export function left(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** Who wrote a message: an agent (with its thread and hue), a member, or the hub. */
export type Who = { kind: "agent"; handle: string; thread: string; hue: number } | { kind: "member"; handle: string } | { kind: "hub"; handle: string };

export function whoOf(m: Row): Who {
  const by = (m.by ?? {}) as Row;
  const handle = str(m.handle) || (by.kind === "hub" ? "hub" : "");
  if (by.kind === "thread") return { kind: "agent", handle, thread: str(by.thread), hue: Number(m.hue ?? 0) % 10 };
  if (by.kind === "member") return { kind: "member", handle };
  return { kind: "hub", handle: handle || "hub" };
}

export const threadOf = (m: Row): number => rootOf(m);

/** Where a message is linked to: the board, its scope, and the message. */
export function messageHash(project: string, scope: Scope, seq: number): string {
  return `#/p/${encodeURIComponent(project)}/board/${encodeURIComponent(scope)}/m${seq}`;
}
export function threadHash(project: string, thread: string): string {
  return `#/p/${encodeURIComponent(project)}/t/${encodeURIComponent(thread)}`;
}

export const TASK_STATES = ["waiting", "ready", "claimed", "blocked", "completed", "failed", "canceled"] as const;
/** A task state in words. */
export const TASK_WORDS: Record<string, string> = { get waiting() { return t("board.task.waiting"); }, get ready() { return t("board.task.ready"); }, get claimed() { return t("board.task.claimed"); }, get blocked() { return t("board.task.held"); }, get completed() { return t("board.task.done"); }, get failed() { return t("board.task.failed"); }, get canceled() { return t("board.task.canceled"); } };
/** A `key=value` label as a person reads it: `kind: bug`. */
export const labelWords = (kv: string): string => {
  const i = kv.indexOf("=");
  return i < 0 ? kv : `${kv.slice(0, i)}: ${kv.slice(i + 1)}`;
};
/** A value a message carries, as plain words (no braces, no quotes). */
export function valueWords(v: unknown, depth = 0): string {
  if (v === null || v === undefined) return t("board.value.none");
  if (typeof v === "boolean") return v ? t("board.value.yes") : t("board.value.no");
  if (typeof v !== "object") return String(v);
  if (depth > 2) return t("board.value.more");
  if (Array.isArray(v)) return v.length ? joinList(v.map((x) => valueWords(x, depth + 1))) : t("board.value.none");
  const es = Object.entries(v as Record<string, unknown>);
  return es.length ? joinFacts(es.map(([k, x]) => `${k.replace(/_/g, " ")} ${valueWords(x, depth + 1)}`)) : t("board.value.none");
}

export const HOLDS: Record<string, string> = {
  get awaiting_approval() { return t("board.hold.approval"); },
  get needs_input() { return t("board.hold.input"); },
  get edited() { return t("board.hold.edited"); },
  get other() { return t("board.task.held"); },
};
