// What the Deliverables screen lists (`DeliverablesIndex.tsx`), worked out of the hub's `deliverables.list`. Pure (no
// page), so the unit tests read it as it is.

import { isCadImage } from "./adapters/routing";
import type { DeliverableRecord } from "./types";

/** One thing delivered. */
export interface Delivered {
  key: string;
  id: string;
  name: string;
  kind: Kind;
  project: string | null;
  thread: string | null;
  /** How many versions it has had. */
  revs: number;
  at: number;
}

export type Kind = "document" | "page" | "data" | "media" | "code" | "file";
/** The kinds in the order the filter offers them, each with its name and the sprite's icon a row leads with. */
export const KINDS: ReadonlyArray<{ kind: Kind; name: string; icon: string }> = [
  { kind: "document", name: "Documents", icon: "i-doc" },
  { kind: "page", name: "Pages", icon: "i-globe" },
  { kind: "data", name: "Data", icon: "i-tbl" },
  { kind: "media", name: "Media", icon: "i-img" },
  { kind: "code", name: "Code", icon: "i-code" },
  { kind: "file", name: "Files", icon: "i-box" },
];
export const iconFor = (kind: Kind): string => KINDS.find((k) => k.kind === kind)!.icon;

const EXT: Record<string, Kind> = {
  md: "document", txt: "document", pdf: "document", docx: "document", doc: "document", pptx: "document", ppt: "document", rtf: "document",
  html: "page", htm: "page",
  csv: "data", tsv: "data", xlsx: "data", xls: "data", json: "data", parquet: "data",
  png: "media", jpg: "media", jpeg: "media", gif: "media", webp: "media", svg: "media", heic: "media", mp4: "media", mov: "media", webm: "media", mp3: "media", wav: "media", m4a: "media",
  diff: "code", patch: "code", js: "code", ts: "code", tsx: "code", py: "code", rs: "code", go: "code", swift: "code", kt: "code", sh: "code", sql: "code", yaml: "code", yml: "code",
  step: "file", stp: "file", iges: "file", igs: "file", dxf: "file", dwg: "file",
};

/** What a file is, by its name first (an agent's `.diff` is often sent as text), then its type. */
export function kindOf(name: string, type = ""): Kind {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
  if (EXT[ext]) return EXT[ext];
  if (type.startsWith("text/html")) return "page";
  if (isCadImage(type)) return "file";
  if (/^(image|video|audio)\//.test(type)) return "media";
  if (/csv|json|spreadsheet/.test(type)) return "data";
  if (/^text\/|pdf|word|presentation/.test(type)) return "document";
  return "file";
}

const s = (v: unknown): string => (typeof v === "string" ? v : "");

export const ofRecord = (d: DeliverableRecord): Delivered => ({
  key: `d:${d.id}`,
  id: d.id,
  name: d.name,
  kind: kindOf(d.name, d.media_type),
  project: d.project ?? null,
  thread: d.thread ?? (d.created_by.kind === "thread" ? s((d.created_by as { thread?: string }).thread) || null : null),
  revs: d.revision_count,
  at: Number(d.updated_at) || 0,
});

/**
 * What a list cut at the newest `most` says of itself, so an older delivery is never taken for one that is not there.
 * Nothing when it is whole (`most` 0). `narrowed`: a search or a kind is chosen; `found`: something of it is shown.
 */
export function partialNote(most: number, narrowed = false, found = true): string {
  if (!most) return "";
  if (!found) return `No match in the newest ${most}`;
  return narrowed ? `From the newest ${most}` : `Showing the newest ${most}`;
}

/**
 * Overlapping reads kept in order: called as a read goes out, it gives what to ask as its answer lands, true unless a
 * read that went out later has landed already. A slow read is only dropped for a newer answer, never for a newer ask.
 */
export function inOrder(): () => () => boolean {
  let asked = 0;
  let landed = 0;
  return () => {
    const n = ++asked;
    return () => n > landed && ((landed = n), true);
  };
}

export interface Span {
  key: "today" | "week" | "earlier";
  name: string;
  items: Delivered[];
}

const DAY = 86_400_000;

/** Newest first, under Today, This week and Earlier (none drawn empty); `q` and `kind` narrow it. */
export function spans(all: readonly Delivered[], now: number, q = "", kind: Kind | "all" = "all"): Span[] {
  const want = q.trim().toLowerCase();
  const shown = all.filter((d) => (kind === "all" || d.kind === kind) && (!want || d.name.toLowerCase().includes(want))).sort((a, b) => b.at - a.at);
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const today = start.getTime();
  const out: Span[] = [
    { key: "today", name: "Today", items: shown.filter((d) => d.at >= today) },
    { key: "week", name: "This week", items: shown.filter((d) => d.at < today && d.at >= today - 6 * DAY) },
    { key: "earlier", name: "Earlier", items: shown.filter((d) => d.at < today - 6 * DAY) },
  ];
  return out.filter((x) => x.items.length);
}
