// Compare's semantic summary in words: each change `crates/office` found between two revisions, one short line.

import { WHOLE_FILE_CHANGE, type CompareChange } from "../notes/notesModel";
import type { CellValue, OfficeChange, OfficeChangeSet } from "./officeTypes";
import "../../i18n/catalogs/en/deliverables";
import { t } from "../../i18n/t";

const MOST_CHARS = 60;

function clip(text: string | null | undefined): string {
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  const cp = [...t];
  return cp.length > MOST_CHARS ? `${cp.slice(0, MOST_CHARS - 1).join("")}…` : t;
}

function valueWords(v: CellValue | undefined, formula?: string | null): string {
  if (formula) return `=${clip(formula)}`;
  if (!v || v.type === "empty") return t("deliverables.diff.empty");
  return clip(String(v.value));
}

const quoted = (words: string | null | undefined) => (clip(words) ? t("deliverables.diff.quoted", { text: clip(words) }) : t("deliverables.diff.empty"));

/** One change as a line: where, then what. */
export function changeLine(c: OfficeChange): { where: string; what: string } {
  const x = c as Record<string, unknown> & { type: string };
  const slide = (i: unknown) => t("deliverables.diff.slide", { n: String(Number(i) + 1) });
  const para = (i: unknown) => t("deliverables.diff.paragraph", { n: String(Number(i) + 1) });
  switch (x.type) {
    case "sheet_added":
      return { where: String(x.name), what: t("deliverables.diff.sheetAdded") };
    case "sheet_removed":
      return { where: String(x.name), what: t("deliverables.diff.sheetRemoved") };
    case "sheet_renamed":
      return { where: String(x.before), what: t("deliverables.diff.renamedTo", { name: String(x.after) }) };
    case "cell_changed":
      return { where: `${String(x.sheet_name)}!${String(x.cell)}`, what: `${valueWords(x.before_value as CellValue, x.before_formula as string | null)} → ${valueWords(x.after_value as CellValue, x.after_formula as string | null)}` };
    case "paragraph_changed":
      return { where: para(x.block_index), what: `${quoted(x.before as string)} → ${quoted(x.after as string)}` };
    case "paragraph_added":
      return { where: para(x.block_index), what: t("deliverables.diff.addedWhat", { what: quoted(x.text as string) }) };
    case "paragraph_removed":
      return { where: para(x.block_index), what: t("deliverables.diff.removedWhat", { what: quoted(x.text as string) }) };
    case "table_changed":
      return { where: t("deliverables.diff.tableAt", { n: String(Number(x.block_index) + 1) }), what: t("deliverables.diff.changed") };
    case "comment_added":
      return { where: t("deliverables.diff.comment"), what: t("deliverables.diff.addedWhat", { what: quoted(x.text as string) }) };
    case "comment_removed":
      return { where: t("deliverables.diff.comment"), what: t("deliverables.diff.removedWhat", { what: quoted(x.text as string) }) };
    case "comment_updated":
      return { where: t("deliverables.diff.comment"), what: x.resolved ? t("deliverables.diff.resolved") : t("deliverables.diff.reopened") };
    case "tracked_changes_delta":
      return { where: t("deliverables.diff.trackedChanges"), what: t("deliverables.diff.changed") };
    case "slide_added":
      return { where: slide(x.slide_index), what: x.title ? t("deliverables.diff.addedWhat", { what: quoted(x.title as string) }) : t("deliverables.diff.added") };
    case "slide_removed":
      return { where: slide(x.slide_index), what: x.title ? t("deliverables.diff.removedWhat", { what: quoted(x.title as string) }) : t("deliverables.diff.removed") };
    case "slide_moved":
      return { where: slide(x.before_index), what: t("deliverables.diff.movedTo", { n: String(Number(x.after_index) + 1) }) };
    case "slide_text_changed":
      return { where: slide(x.slide_index), what: `${quoted(x.before as string)} → ${quoted(x.after as string)}` };
    case "speaker_notes_changed":
      return { where: t("deliverables.diff.notesOf", { slide: slide(x.slide_index) }), what: t("deliverables.diff.changed") };
    default:
      return { where: t("deliverables.diff.document"), what: t("deliverables.diff.changed") };
  }
}

/** What happened to a change Compare walks, in a word; a word not known here is said as it came. */
const HOW = {
  changed: "deliverables.diff.changed",
  added: "deliverables.diff.added",
  removed: "deliverables.diff.removed",
  moved: "deliverables.diff.moved",
  renamed: "deliverables.diff.renamed",
  resolved: "deliverables.diff.resolved",
  reopened: "deliverables.diff.reopened",
} as const;
export const howWord = (how: string): string => (Object.hasOwn(HOW, how) ? t(HOW[how as keyof typeof HOW]) : how);

/** One change as a step of Compare's stepper: where, and what happened there in a word ("Q3!B2 changed"). */
export function compareChangeOf(c: OfficeChange): CompareChange {
  const x = c as Record<string, unknown> & { type: string };
  const how = x.type.endsWith("_added") ? "added" : x.type.endsWith("_removed") ? "removed" : x.type === "slide_moved" ? "moved" : x.type === "sheet_renamed" ? "renamed" : x.type === "comment_updated" ? (x.resolved ? "resolved" : "reopened") : "changed";
  const selector = x.type === "cell_changed" && x.sheet_name && x.cell ? { kind: "cells" as const, sheet_name: String(x.sheet_name), range: String(x.cell) } : null;
  return { selector, where: changeLine(c).where, how };
}

/**
 * What Compare's stepper walks for Office's diff: each listed change; none listed but parts differ ("No content changes;
 * 3 parts differ") or more were counted than listed, one line for the whole file. Only "No changes" is none.
 */
export function officeCompareChanges(d: OfficeChangeSet): CompareChange[] {
  if (d.changes.length > 0) return d.changes.map(compareChangeOf);
  const p = d.parts;
  const partsDiffer = (p?.added?.length ?? 0) + (p?.removed?.length ?? 0) + (p?.modified?.length ?? 0) > 0;
  return partsDiffer || (d.total_changes ?? 0) > 0 ? [WHOLE_FILE_CHANGE] : [];
}
