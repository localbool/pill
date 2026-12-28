// What a `file` part of an ask says in words (Asks v2, slice 5b): the kinds of file it takes, how many, a file's size,
// and how files read back as an answer. Pure, so the control, the answer bar, a row of Needs you and the tests share it.

import { t } from "../i18n/t";
import "../i18n/catalogs/en/inbox";
import { joinList } from "../i18n/join";

/** How many files one `file` part takes, at most (`pill-proto` `ask::FILE_PART_MOST`). */
export const FILE_PART_MOST = 24;

/** Words for a type or an extension a part names in `accept`. */
const NAMED: Record<string, string> = {
  get "image/*"() { return t("inbox.files.images"); },
  get "video/*"() { return t("inbox.files.videos"); },
  get "audio/*"() { return t("inbox.files.audio"); },
  get "text/*"() { return t("inbox.files.textFiles"); },
  "application/pdf": "PDF",
  "text/csv": "CSV",
  get "text/plain"() { return t("inbox.files.text"); },
  "text/markdown": "Markdown",
  "application/json": "JSON",
  "application/zip": "ZIP",
  "image/jpeg": "JPEG",
  "image/svg+xml": "SVG",
  "application/vnd.ms-excel": "Excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "Excel",
  "application/msword": "Word",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "Word",
  ".jpg": "JPEG",
  ".jpeg": "JPEG",
  ".xls": "Excel",
  ".xlsx": "Excel",
  ".doc": "Word",
  ".docx": "Word",
  ".md": "Markdown",
  get ".txt"() { return t("inbox.files.text"); },
};

/** One `accept` entry in words: `.pdf` is PDF, `image/*` Images, `image/png` PNG. */
function acceptWord(entry: string): string {
  const e = entry.trim().toLowerCase();
  if (!e) return "";
  const named = NAMED[e];
  if (named) return named;
  if (e.startsWith(".")) return e.slice(1).toUpperCase();
  const sub = e.split("/")[1] ?? e;
  if (sub === "*") return t("inbox.files.ofKind", { kind: e.split("/")[0]!.replace(/^./, (c) => c.toUpperCase()) });
  // `application/vnd.foo+xml`: its last word, as a person reads a file's kind.
  const last = sub.split(/[.+]/).filter(Boolean).at(-1) ?? sub;
  return last.toUpperCase();
}

/** The kinds of file a part takes, in words, each once: `PDF, CSV`; `Any file` when it names none. */
export function acceptWords(accept: unknown): string {
  const list = Array.isArray(accept) ? accept.filter((x): x is string => typeof x === "string") : [];
  const words = [...new Set(list.map(acceptWord).filter(Boolean))];
  return words.length ? joinList(words) : t("inbox.files.any");
}

/** The hint under the upload control: what it takes, and how many. */
export function uploadHint(accept: unknown, several: boolean): string {
  return several ? t("inbox.files.hint", { kinds: acceptWords(accept), n: FILE_PART_MOST }) : acceptWords(accept);
}

/** The `accept` a file picker is given: advisory, as the record keeps it (a drop or a paste is never held to it). */
export function acceptAttr(accept: unknown): string | undefined {
  const list = Array.isArray(accept) ? accept.filter((x): x is string => typeof x === "string" && x.trim() !== "") : [];
  return list.length ? list.join(",") : undefined;
}

/** A file's size as a person reads it: `812 B`, `14 KB`, `2.4 MB`, `1.1 GB`. */
export function sizeWords(bytes: unknown): string {
  const n = typeof bytes === "number" && Number.isFinite(bytes) && bytes >= 0 ? bytes : 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  const mb = n / (1024 * 1024);
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(1).replace(/\.0$/, "") : Math.round(mb)} MB`;
  const gb = mb / 1024;
  return `${gb < 10 ? gb.toFixed(1).replace(/\.0$/, "") : Math.round(gb)} GB`;
}

/** Files read back as an answer: one by its name, several by how many. */
export function filesLabel(names: string[], count = names.length): string {
  if (count === 1) return names[0]?.trim() || t("inbox.files.one");
  return t("inbox.files.many", { n: count });
}

/** What `stored` (what the hub kept of an answer's files) says of each: its id, name, size and type. */
export type StoredFile = { id: string; name: string; size: number | null; mime: string };

/** An answer's files as the hub kept them; before the hub has said (an answer drawn ahead of it), by id alone. */
export function storedFiles(value: unknown): StoredFile[] {
  const v = (value && typeof value === "object" ? value : {}) as { files?: unknown; stored?: unknown };
  const stored = Array.isArray(v.stored) ? v.stored : [];
  const byId = new Map<string, StoredFile>();
  for (const s of stored) {
    if (!s || typeof s !== "object") continue;
    const m = s as { id?: unknown; name?: unknown; size?: unknown; mime?: unknown };
    if (typeof m.id !== "string") continue;
    byId.set(m.id, { id: m.id, name: typeof m.name === "string" ? m.name : "", size: typeof m.size === "number" ? m.size : null, mime: typeof m.mime === "string" ? m.mime : "" });
  }
  const ids = Array.isArray(v.files) ? v.files.filter((x): x is string => typeof x === "string") : [...byId.keys()];
  return ids.map((id) => byId.get(id) ?? { id, name: "", size: null, mime: "" });
}
