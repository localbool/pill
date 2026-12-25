// A machine's disk (Settings, Places, a machine's page), the parts that need no page: what it said its Pill folder holds
// (`Node.storage`) and how its cleanup is set (`Node.retention`), read whole whatever is left out; sizes and windows as
// a person reads them; each setting's choices and the arguments of `node.retention_configure` a choice sends; and when
// what a press asked for has come back. The bounds and the field names are the hub's (`pill/crates/proto/src/storage.rs`).

import { harnessName } from "./authModel";

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
/** A count or a size: whole and never below nothing, 0 for what is no number. */
const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

// ---------------------------------------------------------------- what it holds

export interface HarnessUse {
  id: string;
  name: string;
  bytes: number;
  sessions: number;
  /** 0: no cap. */
  cap: number;
  over: number;
}

export interface Sweep {
  at: number;
  dryRun: boolean;
  bytes: number;
}

export interface StorageReport {
  measuredAt: number;
  automatic: boolean;
  total: number;
  reclaimable: number;
  diskFree: number;
  /** 0: the machine cannot tell. */
  diskTotal: number;
  threads: number;
  folders: number;
  worktrees: number;
  engine: number;
  database: number;
  other: number;
  /** Those that hold anything, the largest first. */
  harnesses: HarnessUse[];
  sweep: Sweep | null;
  error: string;
}

/** A harness as a person reads it; an id this client has no name for, its words apart and its first letter a capital. */
export function harnessLabel(id: string): string {
  const known = harnessName(id);
  if (known !== id) return known;
  const words = id.replace(/[-_.\s]+/g, " ").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : "Unknown";
}

/** `Node.storage` as this page reads it; null until the machine has said anything. */
export function reportOf(storage: unknown): StorageReport | null {
  if (!storage || typeof storage !== "object") return null;
  const s = obj(storage);
  const sweep = s.last_sweep ? obj(s.last_sweep) : null;
  return {
    measuredAt: count(s.measured_at),
    automatic: s.automatic_enabled !== false,
    total: count(s.total_bytes),
    reclaimable: count(s.reclaimable_bytes),
    diskFree: count(s.disk_free_bytes),
    diskTotal: count(s.disk_total_bytes),
    threads: count(s.threads_bytes) + count(s.worktrees_bytes),
    folders: count(s.thread_dirs),
    worktrees: count(s.worktrees),
    engine: count(s.engine_bytes),
    database: count(s.database_bytes),
    other: count(s.other_bytes),
    harnesses: (Array.isArray(s.harnesses) ? s.harnesses : [])
      .map(obj)
      .map((h) => ({ id: String(h.harness ?? ""), name: harnessLabel(String(h.harness ?? "")), bytes: count(h.bytes), sessions: count(h.sessions), cap: count(h.cap_bytes), over: count(h.over_cap_bytes) }))
      .filter((h) => h.bytes > 0 || h.sessions > 0)
      .sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name)),
    sweep: sweep && count(sweep.at) ? { at: count(sweep.at), dryRun: sweep.dry_run === true, bytes: count(sweep.bytes_freed) } : null,
    error: typeof s.last_error === "string" ? s.last_error.trim() : "",
  };
}

export type PartId = "threads" | "harnesses" | "engine" | "other";
export interface Part {
  id: PartId;
  name: string;
  bytes: number;
  /** Of the parts' sum, 0 to 100: 0 for each while they hold nothing. */
  percent: number;
}

/** What the folder is made of, in the order its bar and its rows are drawn. */
export function partsOf(r: StorageReport): Part[] {
  const parts: Array<[PartId, string, number]> = [
    ["threads", "Threads & worktrees", r.threads],
    ["harnesses", "Harness sessions", r.harnesses.reduce((a, h) => a + h.bytes, 0)],
    ["engine", "Engine & database", r.engine + r.database],
    ["other", "Other", r.other],
  ];
  const sum = parts.reduce((a, [, , bytes]) => a + bytes, 0);
  return parts.map(([id, name, bytes]) => ({ id, name, bytes, percent: sum > 0 ? (bytes / sum) * 100 : 0 }));
}

/** The cap every harness that holds anything is held to (0: none), as a machine sets one for all; null where they differ. */
export const sharedCap = (harnesses: readonly HarnessUse[]): number | null => {
  const cap = harnesses[0]?.cap ?? 0;
  return harnesses.every((h) => h.cap === cap) ? cap : null;
};

/**
 * The harnesses as they stand by the cap set here (`retention.harness_max_mb`, 0: none), whatever their report was
 * measured under: a machine takes a new cap at once and says its last report again unmeasured, so the report's own cap
 * and over are the old one's until its next measure. With none set, the report's: the machine's default is its own.
 */
export function effectiveHarnesses(harnesses: readonly HarnessUse[], retention: Retention): HarnessUse[] {
  const mb = retention.harness_max_mb;
  if (mb === undefined) return [...harnesses];
  const cap = mb * 1024 * 1024;
  return harnesses.map((h) => ({ ...h, cap, over: cap > 0 ? Math.max(0, h.bytes - cap) : 0 }));
}

const UNITS = ["B", "KB", "MB", "GB", "TB"];
/** A size: `812 B`, `340 MB`, `5.2 GB`, `1.8 TB`. In steps of 1024, as the caps are set (a cap of 4096 MiB is `4 GB`). */
export function sizeSaid(bytes: number): string {
  let v = count(bytes);
  let i = 0;
  // The next unit from where this one would round to 1024 of itself.
  while (i < UNITS.length - 1 && Math.round(v) >= 1024) {
    v /= 1024;
    i++;
  }
  return `${i > 1 && v < 9.95 ? v.toFixed(1).replace(/\.0$/, "") : Math.round(v)} ${UNITS[i]}`;
}

/** A count and its word: `1 worktree`, `1,204 sessions`. */
export const counted = (n: number, word: string): string => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;

/** What a sweep did, never a dry run said as a cleanup: `Cleaned 1.4 GB`, `Dry run 1.4 GB`, `Nothing to free`. */
export const sweepSaid = (s: Sweep): string => (s.bytes <= 0 ? "Nothing to free" : `${s.dryRun ? "Dry run" : "Cleaned"} ${sizeSaid(s.bytes)}`);

/** What a machine said went wrong, in the app's words: its own "node" (never a file's or a program's, `~/node/x`, `node.js`) is a machine. */
export const machineWords = (said: string): string =>
  said.replace(/(?<![\w./~-])node(s?)(?![\w/-]|\.\w)/gi, (word, s: string) => `${word[0] === "N" ? "M" : "m"}achine${s}`);

// ------------------------------------------------------------ what a press waits on

/** What is asked of a machine, whose answer is a later report of its own: the hub's answer says only that it was sent. */
export type Asked = "refresh" | "cleanup";
export const ASKS: Record<Asked, string> = { refresh: "node.storage_refresh", cleanup: "node.gc_run" };

/** Where a machine's report stood as something was asked of it, on the machine's own clock. */
export interface Mark {
  measuredAt: number;
  sweepAt: number;
}
export const markOf = (r: StorageReport | null): Mark => ({ measuredAt: r?.measuredAt ?? 0, sweepAt: r?.sweep?.at ?? 0 });

/** Whether the report `now` answers what was asked at `from`: a later measure, or for a cleanup a later sweep that was no dry run. */
export function answered(asked: Asked, from: Mark, now: StorageReport | null): boolean {
  const at = markOf(now);
  return asked === "refresh" ? at.measuredAt > from.measuredAt : !now?.sweep?.dryRun && at.sweepAt > from.sweepAt;
}

// ------------------------------------------------------------- how its cleanup is set

export type LimitField = "harness_max_mb" | "open_worktree_keep_hours" | "open_empty_dir_keep_hours" | "open_session_keep_hours" | "archived_session_keep_hours" | "thread_dir_keep_hours";
export type Retention = Partial<Record<LimitField, number>> & { enabled?: boolean };

const DAY = 24;
/** The limits that are read together: how large, how long idle, how long archived. */
export type LimitGroup = "size" | "idle" | "archived";
/** Each limit a member sets, as its row is drawn: its group, its name, the values offered, and what 0 is called. */
export const LIMITS: ReadonlyArray<{ field: LimitField; group: LimitGroup; name: string; offered: readonly number[]; zero: string }> = [
  { field: "harness_max_mb", group: "size", name: "Harness cap", offered: [1, 2, 4, 8, 16, 32].map((gb) => gb * 1024), zero: "No cap" },
  { field: "open_worktree_keep_hours", group: "idle", name: "Idle worktrees", offered: [1, 3, 7, 14, 30].map((d) => d * DAY), zero: "Off" },
  { field: "open_session_keep_hours", group: "idle", name: "Idle sessions", offered: [7, 14, 30, 90].map((d) => d * DAY), zero: "Off" },
  { field: "open_empty_dir_keep_hours", group: "idle", name: "Idle empty folders", offered: [7, 14, 30, 90].map((d) => d * DAY), zero: "Off" },
  { field: "thread_dir_keep_hours", group: "archived", name: "Archived threads", offered: [7, 14, 30, 90].map((d) => d * DAY), zero: "Off" },
  { field: "archived_session_keep_hours", group: "archived", name: "Archived sessions", offered: [7, 14, 30, 90].map((d) => d * DAY), zero: "Off" },
];

/** `Node.retention`: what the member set, each left out where the machine goes by its own. */
export function retentionOf(retention: unknown): Retention {
  const r = obj(retention);
  const out: Retention = {};
  if (typeof r.enabled === "boolean") out.enabled = r.enabled;
  for (const { field } of LIMITS) {
    const v = r[field];
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) out[field] = v;
  }
  return out;
}

/** Whether anything is set over the machine's own. */
export const isSet = (r: Retention): boolean => Object.keys(r).length > 0;

/**
 * Whether the machine cleans up by itself. The member's setting wins over the machine's environment, as it does on the
 * machine; with none, what the machine said (its environment may have turned it off); on until it has said anything.
 */
export const automaticOn = (set: Retention, report: StorageReport | null): boolean => set.enabled ?? report?.automatic ?? true;

/** The choice that leaves a limit to the machine: it names no number, since the machine's environment may set its own. */
export const OWN = "own";

const limitSaid = (field: LimitField, v: number): string => {
  if (field === "harness_max_mb") return v < 1024 ? `${v} MB` : `${Math.round((v / 1024) * 100) / 100} GB`;
  return v % DAY === 0 ? counted(v / DAY, "day") : counted(v, "hour");
};

/** A limit's choices: the machine's own, the offered values with a saved one of another size kept among them, then none. */
export function limitOptions(limit: (typeof LIMITS)[number], saved: number | undefined): Array<{ value: string; name: string }> {
  const values = saved && !limit.offered.includes(saved) ? [...limit.offered, saved].sort((a, b) => a - b) : limit.offered;
  return [{ value: OWN, name: "Machine default" }, ...values.map((v) => ({ value: String(v), name: limitSaid(limit.field, v) })), { value: "0", name: limit.zero }];
}

/** The choice a limit is at now. */
export const limitValue = (saved: number | undefined): string => (saved === undefined ? OWN : String(saved));

/** What `node.retention_configure` is sent for a choice, beside the machine: the value, or the field given back. */
export const limitArgs = (field: LimitField, choice: string): Record<string, unknown> => (choice === OWN ? { clear: [field] } : { [field]: Number(choice) });
