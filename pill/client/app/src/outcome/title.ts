// A task's title as its row and its page draw it: a short code it opens with in brackets (`[DUR-4] Fix the reconnect`,
// `[Durability DUR-4 · reconnect] Fix it`) set apart as a badge, the words after it as the title. The whole title as
// written stays the row's tooltip and what Find matches, so nothing of it is lost. What closes a task, in words, lives
// here too: neither needs a page, so both are read by the unit tests as they are.

import { t } from "../i18n/t";
import "../i18n/catalogs/en/project";

/** A title as it is drawn: each line trimmed and empty ones dropped (as `Long.tsx`'s `lines`). */
const lines = (s: string): string =>
  s
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .join("\n");

/** The longest bracketed tag that is the code itself. */
const CODE_MAX = 24;
/** An identifier inside a longer tag: `DUR-4`, `MOBILITY-S3`, `IH-2`, `P1`, `R5A`. */
const TOKEN = /\b([A-Z]{2,}[A-Z0-9]*-\d+[A-Za-z0-9-]*|[A-Z]\d+[A-Za-z0-9-]*)\b/;

export type TaskTitle = { code: string | null; title: string };

/**
 * A title's leading `[...]` code, when it has one and words after it: the tag itself when it is short, else the first
 * identifier in it; with neither, no code and the title as written (its lines trimmed).
 */
export function parseTaskTitle(raw: string): TaskTitle {
  const all = lines(raw ?? "");
  // Never a nested bracket (`[[A]] foo`) nor a Markdown link (`[docs](https://…)`): those are words, not a code.
  const m = /^\[([^\][\n]+)\](?!\()[ \t]*(?:[-–—:·|][ \t]*)?([\s\S]*)$/.exec(all);
  if (!m) return { code: null, title: all };
  const tag = m[1]!.trim();
  const rest = m[2]!.trim();
  // A checkbox (`[x] Done`, `[ ] Do`) is a list's mark, not a code.
  if (!tag || !rest || /^[xX]$/.test(tag)) return { code: null, title: all };
  if (tag.length <= CODE_MAX) return { code: tag, title: rest };
  const token = TOKEN.exec(tag);
  return token && token[1]!.length <= CODE_MAX ? { code: token[1]!, title: rest } : { code: null, title: all };
}

const str = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
type Row = Record<string, unknown>;

/** What closes a task, in words: how it closes, then by whom or on what. */
export function closesText(i: Row, me: string | null = null): string {
  const c = (i.closes_on ?? {}) as Row;
  const h = (i.holder ?? {}) as Row;
  if (c.kind === "manual") return h.kind === "member" && h.member === me ? t("project.closes.manualYou") : t("project.closes.manualHolder");
  if (c.kind === "answer") return t("project.closes.answered");
  if (c.kind === "check") return c.version ? t("project.closes.passesOn", { check: str(c.name), version: str(c.version) }) : t("project.closes.passes", { check: str(c.name) });
  if (c.kind === "event") return t("project.closes.reported", { event: str(c.pattern) });
  return "";
}
