// A thread's deliverables and files in one list (Wave N13, waves/active #38323 §3.B), as data: every deliverable it
// made (older turns above Show earlier too), the charts, tables and views its replies drew, and the PDFs, pictures and
// other files that went back and forth in it, newest first and each once. Pure, so it is tested with no page
// (`thread-ergonomics.test.mjs`); `ThreadAssetsDrawer.tsx` draws it.

import { split } from "../md/split";
import { isCadImage } from "../deliverables/adapters/routing";
import { directives, isFileHref, kindOf, pathOfHref } from "../files/fileLinks";
import { mayCarryAttached, readAttached } from "../attach/format";
import type { SentFile, SentNodeFile } from "../attach/format";
import { localeNow } from "../i18n/current";
import { t } from "../i18n/t";
import type { Key } from "../i18n/types";
import "../i18n/catalogs/en/thread";

export type AssetCategory = "deliverable" | "chart" | "pdf" | "image" | "file";
export type AssetFilter = "all" | AssetCategory;

export type AssetOpen =
  | { kind: "deliverable"; id: string }
  | { kind: "kept"; id: string; name: string }
  | { kind: "node"; path: string; node: string | null }
  | { kind: "viz"; viz: "chart" | "table" | "view"; nth: number; title: string };

export interface Asset {
  /** Stable while the thread is open; never drawn. */
  key: string;
  category: AssetCategory;
  name: string;
  /** What it is, in a word or two: PDF, Image, Chart, Table, View, Doc, App build, Web deploy… */
  type: string;
  /** Short tokens after it: a revision, Beside, Proposed, a chart's kind, a table's rows. */
  tokens: string[];
  /** When it was made or last changed, for its time and the newest-first order. */
  at: number;
  /** The turn it came in, where there is one: Jump to turn. */
  turnKey: string | null;
  open: AssetOpen;
}

export interface AssetDeliverable {
  id: string;
  name: string;
  media_type?: string | null;
  revision_count: number;
  updated_at: number;
  /** Its node file's machine and path, or its kept file's id, so the same file met again as a link or an attachment is listed once. */
  node?: string | null;
  path?: string | null;
  attachment?: string | null;
  /** A release: what its card's head says it is (`Web deploy`), or `true` for an app build. */
  release?: boolean | string;
  beside?: boolean;
  proposed?: boolean;
  /** Where its signature stands, as one word (`Sent`, `Signed`, `Declined`, `Voided`; NI-W6): "" or none for no envelope. */
  signature?: string | null;
  /** The turn its card stands in, when it stands in one. */
  turnKey?: string | null;
}

export interface AssetTurn {
  kind: string;
  key: string;
  at: number;
  /** A message's words as kept (its `pill-attached` block in them): a member's, the hub's, another thread's. */
  text?: string;
  /** The files a message carried. */
  files?: readonly SentFile[];
  /** An agent turn's words, block by block. */
  texts?: readonly string[];
  /** The channel a message came in on, who sent it, and whether `thread.send_attached` wrote it (`mayCarryAttached`):
   * its block is read for files only where it may carry one (#44299 N6). */
  via?: string;
  from?: unknown;
  attached?: boolean;
}

const PICTURE_MIME = /^image\//i;
const PDF_MIME = /^application\/pdf$/i;
/** An address that is not a file on a machine or the hub: a page on the web, a data URL, a fragment. */
const WEB = /^(https?:|data:|blob:|mailto:|#)/i;

const nameOf = (path: string): string => {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return path.slice(cut + 1) || path;
};

/** A kept file's category, by what it was said to be, else by its name. */
export function keptCategory(f: { name: string; mime?: string | null }): AssetCategory {
  if (PDF_MIME.test(f.mime ?? "") || /\.pdf$/i.test(f.name)) return "pdf";
  if (PICTURE_MIME.test(f.mime ?? "") && !/svg/i.test(f.mime ?? "") && !isCadImage(f.mime ?? "")) return "image";
  const k = kindOf(f.name);
  if (k === "pdf") return "pdf";
  if (k === "picture") return "image";
  return "file";
}

/** A file on a machine's category, by its name. */
export function pathCategory(path: string): AssetCategory {
  const k = kindOf(path);
  return k === "pdf" ? "pdf" : k === "picture" ? "image" : "file";
}

/** What each kind of file is called, by its English word, which is what the rules below tell them apart by. */
const TYPE_SAYS = {
  "Pull request": "thread.assets.pullRequest",
  PDF: "thread.assets.pdf",
  Image: "thread.assets.image",
  Video: "thread.assets.video",
  Audio: "thread.assets.audio",
  Sheet: "thread.assets.sheet",
  Slides: "thread.assets.slides",
  Page: "thread.assets.page",
  Doc: "thread.assets.doc",
  Deliverable: "thread.assets.deliverable",
  File: "thread.assets.file",
} as const satisfies Record<string, Key>;
type FileKind = keyof typeof TYPE_SAYS;

/** What a file is, one word, from its type and name. */
export function typeWord(mime: string | null | undefined, name: string, release: boolean | string = false): string {
  if (release) return typeof release === "string" ? release : t("thread.deliverable.appBuild");
  return t(TYPE_SAYS[kindOfFile(mime, name)]);
}

function kindOfFile(mime: string | null | undefined, name: string): FileKind {
  const m = (mime ?? "").toLowerCase();
  // A forge's pull request kept by the hub (NI-W2): its JSON snapshot is a pull request to the person, never a file.
  if (m.split(";")[0]!.trim() === "application/vnd.pill.pull-request+json") return "Pull request";
  const ext = (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? "").toLowerCase();
  if (m === "application/pdf" || ext === "pdf") return "PDF";
  if ((m.startsWith("image/") && !isCadImage(m)) || ["png", "jpg", "jpeg", "gif", "webp", "heic", "avif", "svg"].includes(ext)) return "Image";
  if (m.startsWith("video/")) return "Video";
  if (m.startsWith("audio/")) return "Audio";
  if (/spreadsheet|ms-excel|csv/.test(m) || ["xlsx", "xls", "csv", "tsv", "numbers"].includes(ext)) return "Sheet";
  if (/presentation|powerpoint/.test(m) || ["pptx", "ppt", "key"].includes(ext)) return "Slides";
  if (/html/.test(m) || ["html", "htm"].includes(ext)) return "Page";
  if (/wordprocessing|msword|markdown|text\/plain|rtf/.test(m) || ["docx", "doc", "md", "txt", "rtf"].includes(ext)) return "Doc";
  return "Deliverable";
}

const fileType = (category: AssetCategory, name: string, mime?: string | null): string => {
  if (category === "pdf") return t("thread.assets.pdf");
  if (category === "image") return t("thread.assets.image");
  const w = kindOfFile(mime, name);
  return t(TYPE_SAYS[w === "Deliverable" ? "File" : w]);
};

/** The kinds of chart a reply may draw (`viz/geometry.ts`); any other is said as its spec writes it. */
const CHART_SAYS = { bar: "thread.assets.bar", line: "thread.assets.line", area: "thread.assets.area", donut: "thread.assets.donut", stat: "thread.assets.stat" } as const satisfies Record<string, Key>;

const chartWord = (kind: unknown): string => {
  const k = typeof kind === "string" ? kind.trim() : "";
  if (Object.hasOwn(CHART_SAYS, k)) return t(CHART_SAYS[k as keyof typeof CHART_SAYS]);
  return k ? `${k.charAt(0).toUpperCase()}${k.slice(1)}` : "";
};

/** The files an agent's words show or link that are no page on the web: pictures shown (`![…](…)`), PDFs linked. */
export function linkedFiles(text: string): Array<{ path: string; name: string; category: "pdf" | "image" }> {
  const out: Array<{ path: string; name: string; category: "pdf" | "image" }> = [];
  for (const m of text.matchAll(/(!?)\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
    const href = m[3]!;
    if (WEB.test(href) || !isFileHref(href)) continue;
    const path = pathOfHref(href);
    const cat = pathCategory(path);
    const shown = m[1] === "!";
    if (cat === "file") continue;
    const alt = m[2]!.trim();
    out.push({ path, name: shown || !alt ? nameOf(path) : alt, category: cat === "pdf" ? "pdf" : "image" });
  }
  return out;
}

/** Each turn's own assets as last read, by its key: read again only once its words or its files change. */
export type AssetCache = Map<string, { sig: string; list: Asset[] }>;

/** What a turn's assets are read from, as one string: the same string, the same assets. Their types are words, so the language too. */
const signature = (t: AssetTurn): string =>
  `${localeNow()}\u0000${t.kind}\u0000${t.at}\u0000${mayCarryAttached(t) ? 1 : 0}\u0000${t.text ?? ""}\u0000${(t.files ?? []).map((f) => f.id).join(",")}\u0000${(t.texts ?? []).join("\u0001")}`;

/** What one turn holds, last drawn first: an agent's charts, tables, views and the PDFs and pictures it linked; a message's files. */
export function turnAssets(turn: AssetTurn): Asset[] {
  if (turn.kind === "ag") {
    let charts = 0;
    let tables = 0;
    let views = 0;
    const found: Asset[] = [];
    for (const text of turn.texts ?? []) {
      for (const part of directives(text)) {
        if ("directive" in part) {
          const p = part.directive.path;
          if (!p) continue;
          if (kindOf(p) === "html") {
            found.push({ key: `v:${turn.key}:view:${views}`, category: "chart", name: nameOf(p), type: t("thread.assets.view"), tokens: [], at: turn.at, turnKey: turn.key, open: { kind: "viz", viz: "view", nth: views++, title: nameOf(p) } });
          } else {
            const cat = pathCategory(p);
            if (cat !== "file") found.push({ key: `n::${p}`, category: cat, name: nameOf(p), type: fileType(cat, p), tokens: [], at: turn.at, turnKey: turn.key, open: { kind: "node", path: p, node: null } });
          }
          continue;
        }
        for (const piece of split(part.text)) {
          if (piece.kind === "chart") {
            const spec = (piece.spec ?? {}) as { title?: unknown; kind?: unknown };
            const title = typeof spec.title === "string" && spec.title.trim() ? spec.title.trim() : t("thread.assets.chart");
            const kind = chartWord(spec.kind);
            found.push({ key: `v:${turn.key}:chart:${charts}`, category: "chart", name: title, type: t("thread.assets.chart"), tokens: kind ? [kind] : [], at: turn.at, turnKey: turn.key, open: { kind: "viz", viz: "chart", nth: charts++, title } });
          } else if (piece.kind === "table") {
            const spec = (piece.spec ?? {}) as { title?: unknown; rows?: unknown };
            const title = typeof spec.title === "string" && spec.title.trim() ? spec.title.trim() : t("thread.assets.table");
            const rows = Array.isArray(spec.rows) ? spec.rows.length : 0;
            found.push({ key: `v:${turn.key}:table:${tables}`, category: "chart", name: title, type: t("thread.assets.table"), tokens: rows ? [rows === 1 ? t("thread.assets.rows.one") : t("thread.assets.rows.many", { n: String(rows) })] : [], at: turn.at, turnKey: turn.key, open: { kind: "viz", viz: "table", nth: tables++, title } });
          } else if (piece.kind === "view") {
            const spec = (piece.spec ?? {}) as { title?: unknown };
            const title = typeof spec.title === "string" && spec.title.trim() ? spec.title.trim() : t("thread.assets.view");
            found.push({ key: `v:${turn.key}:view:${views}`, category: "chart", name: title, type: t("thread.assets.view"), tokens: [], at: turn.at, turnKey: turn.key, open: { kind: "viz", viz: "view", nth: views++, title } });
          } else if (piece.kind === "md") {
            for (const f of linkedFiles(piece.text)) found.push({ key: `n::${f.path}`, category: f.category, name: f.name, type: fileType(f.category, f.path), tokens: [], at: turn.at, turnKey: turn.key, open: { kind: "node", path: f.path, node: null } });
          }
        }
      }
    }
    return found.reverse();
  }
  if (turn.kind !== "me" && turn.kind !== "sys" && turn.kind !== "agent") return [];
  const found: Asset[] = [];
  // Only a message that may carry a block (`mayCarryAttached`) reads one: in one a channel brought in, or an agent's
  // plain `thread.send`, it is its sender's words, never files (a forged `/etc/passwd`) listed here to open.
  const attached = turn.text && mayCarryAttached(turn) ? readAttached(turn.text) : null;
  const kept: SentFile[] = [...(attached?.attachments ?? []), ...(turn.files ?? [])];
  const nodeFiles: SentNodeFile[] = attached?.files ?? [];
  for (const f of nodeFiles) {
    const name = f.name || nameOf(f.path);
    const cat = pathCategory(f.path);
    // Keyed by its machine too: the same path on two machines is two files.
    found.push({ key: `n:${f.node ?? ""}:${f.path}`, category: cat, name, type: fileType(cat, name), tokens: [], at: turn.at, turnKey: turn.key, open: { kind: "node", path: f.path, node: f.node ?? null } });
  }
  for (const f of kept) {
    const cat = keptCategory(f);
    found.push({ key: `k:${f.id}`, category: cat, name: f.name || t("thread.assets.file"), type: fileType(cat, f.name, f.mime), tokens: [], at: turn.at, turnKey: turn.key, open: { kind: "kept", id: f.id, name: f.name } });
  }
  return found;
}

/**
 * Every deliverable and file of the thread, newest first, each once: the deliverables (`all`, newest change first),
 * then what the turns hold, a deliverable's own file met again as a link or an attachment left out. `cache` keeps each
 * turn's own read while its words stay the same (a reply streaming in reads only its own turn again).
 */
export function buildAssets(i: {
  deliverables: readonly AssetDeliverable[];
  turns: readonly AssetTurn[];
  cache?: AssetCache;
  /** The thread's own machine: a link naming no machine and a file attached from it are the same file. */
  node?: string | null;
}): Asset[] {
  const own = i.node || null;
  const out: Asset[] = [];
  const seen = new Set<string>();
  const add = (a: Asset, ...same: Array<string | null | undefined>) => {
    const keys = [a.key, ...same.filter((s): s is string => !!s)];
    if (keys.some((k) => seen.has(k))) return;
    for (const k of keys) seen.add(k);
    out.push(a);
  };
  for (const d of i.deliverables) {
    const tokens: string[] = [];
    if (d.beside) tokens.push(t("thread.assets.beside"));
    if (d.proposed) tokens.push(t("thread.assets.proposed"));
    if (d.revision_count > 1) tokens.push(t("thread.deliverable.rev", { n: String(d.revision_count) }));
    if (d.signature) tokens.push(d.signature);
    add(
      { key: `d:${d.id}`, category: "deliverable", name: d.name || t("thread.assets.deliverable"), type: typeWord(d.media_type, d.name, d.release), tokens, at: d.updated_at, turnKey: d.turnKey ?? null, open: { kind: "deliverable", id: d.id } },
      d.path ? `n:${d.node ?? ""}:${d.path}` : null,
      // A link to its path that names no machine is the same file, unless it lies on another machine than the thread's.
      d.path && (!d.node || !own || d.node === own) ? `n::${d.path}` : null,
      d.attachment ? `k:${d.attachment}` : null,
    );
  }
  const live = new Set<string>();
  // Newest turn first: a file sent again later is listed once, at its newest.
  for (let t = i.turns.length - 1; t >= 0; t--) {
    const turn = i.turns[t]!;
    let list: Asset[];
    if (i.cache) {
      live.add(turn.key);
      const sig = signature(turn);
      const had = i.cache.get(turn.key);
      if (had && had.sig === sig) list = had.list;
      else i.cache.set(turn.key, { sig, list: (list = turnAssets(turn)) });
    } else list = turnAssets(turn);
    for (const a of list) {
      // On the thread's own machine, a link naming no machine and a file attached from that machine are one file.
      if (own && a.open.kind === "node") add(a, a.open.node === own ? `n::${a.open.path}` : !a.open.node ? `n:${own}:${a.open.path}` : null);
      else add(a);
    }
  }
  // Turns no longer read in (a window that moved): their reads go.
  if (i.cache) for (const k of i.cache.keys()) if (!live.has(k)) i.cache.delete(k);
  // Newest first; a stable sort keeps each list's own order among equals (deliverables first).
  return out.map((a, n) => ({ a, n })).sort((x, y) => y.a.at - x.a.at || x.n - y.n).map((x) => x.a);
}

/** The same assets as drawn: a streamed piece that changes none of them redraws nothing. */
export function sameAssets(a: readonly Asset[], b: readonly Asset[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let n = 0; n < a.length; n++) {
    const x = a[n]!;
    const y = b[n]!;
    if (x.key !== y.key || x.name !== y.name || x.type !== y.type || x.at !== y.at || x.turnKey !== y.turnKey || x.tokens.join("\u0000") !== y.tokens.join("\u0000")) return false;
  }
  return true;
}

const CATEGORY_LABEL = { deliverable: "thread.assets.deliverables", chart: "thread.assets.charts", pdf: "thread.assets.pdfs", image: "thread.assets.images", file: "thread.assets.files" } as const satisfies Record<AssetCategory, Key>;
const CATEGORY_ORDER: readonly AssetCategory[] = ["deliverable", "chart", "pdf", "image", "file"];

/** The drawer's filter pills: All, then only the categories the thread has, each with its count. */
export function assetFilters(list: readonly Asset[]): Array<{ id: AssetFilter; label: string; count: number }> {
  const n = new Map<AssetCategory, number>();
  for (const a of list) n.set(a.category, (n.get(a.category) ?? 0) + 1);
  return [{ id: "all" as AssetFilter, label: t("thread.assets.all"), count: list.length }, ...CATEGORY_ORDER.filter((c) => n.get(c)).map((c) => ({ id: c as AssetFilter, label: t(CATEGORY_LABEL[c]), count: n.get(c)! }))];
}

/** The list under a pill and the words typed in the filter field (its name or its type, any case). */
export function filterAssets(list: readonly Asset[], filter: AssetFilter, query = ""): Asset[] {
  const q = query.trim().toLowerCase();
  return list.filter((a) => (filter === "all" || a.category === filter) && (!q || a.name.toLowerCase().includes(q) || a.type.toLowerCase().includes(q)));
}

/** From how many items the drawer offers its filter field. */
export const FILTER_FIELD_FROM = 8;

/** The header button's name: what it opens and how many, never a sentence. */
export const assetsLabel = (n: number): string => t("thread.assets.titleCount", { n: String(n) });
