// Compare's semantic summary in words: each change `crates/office` found between two revisions, one short line.

import { WHOLE_FILE_CHANGE, type CompareChange } from "../notes/notesModel";
import type { CellValue, OfficeChange, OfficeChangeSet } from "./officeTypes";

const MOST_CHARS = 60;

function clip(text: string | null | undefined): string {
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  const cp = [...t];
  return cp.length > MOST_CHARS ? `${cp.slice(0, MOST_CHARS - 1).join("")}…` : t;
}

function valueWords(v: CellValue | undefined, formula?: string | null): string {
  if (formula) return `=${clip(formula)}`;
  if (!v || v.type === "empty") return "empty";
  return clip(String(v.value));
}

const quoted = (t: string | null | undefined) => (clip(t) ? `“${clip(t)}”` : "empty");

/** One change as a line: where, then what. */
export function changeLine(c: OfficeChange): { where: string; what: string } {
  const x = c as Record<string, unknown> & { type: string };
  const slide = (i: unknown) => `Slide ${Number(i) + 1}`;
  const para = (i: unknown) => `Paragraph ${Number(i) + 1}`;
  switch (x.type) {
    case "sheet_added":
      return { where: String(x.name), what: "sheet added" };
    case "sheet_removed":
      return { where: String(x.name), what: "sheet removed" };
    case "sheet_renamed":
      return { where: String(x.before), what: `renamed to ${String(x.after)}` };
    case "cell_changed":
      return { where: `${String(x.sheet_name)}!${String(x.cell)}`, what: `${valueWords(x.before_value as CellValue, x.before_formula as string | null)} → ${valueWords(x.after_value as CellValue, x.after_formula as string | null)}` };
    case "paragraph_changed":
      return { where: para(x.block_index), what: `${quoted(x.before as string)} → ${quoted(x.after as string)}` };
    case "paragraph_added":
      return { where: para(x.block_index), what: `added ${quoted(x.text as string)}` };
    case "paragraph_removed":
      return { where: para(x.block_index), what: `removed ${quoted(x.text as string)}` };
    case "table_changed":
      return { where: `Table at paragraph ${Number(x.block_index) + 1}`, what: "changed" };
    case "comment_added":
      return { where: "Comment", what: `added ${quoted(x.text as string)}` };
    case "comment_removed":
      return { where: "Comment", what: `removed ${quoted(x.text as string)}` };
    case "comment_updated":
      return { where: "Comment", what: x.resolved ? "resolved" : "reopened" };
    case "tracked_changes_delta":
      return { where: "Tracked changes", what: "changed" };
    case "slide_added":
      return { where: slide(x.slide_index), what: x.title ? `added ${quoted(x.title as string)}` : "added" };
    case "slide_removed":
      return { where: slide(x.slide_index), what: x.title ? `removed ${quoted(x.title as string)}` : "removed" };
    case "slide_moved":
      return { where: slide(x.before_index), what: `moved to ${Number(x.after_index) + 1}` };
    case "slide_text_changed":
      return { where: slide(x.slide_index), what: `${quoted(x.before as string)} → ${quoted(x.after as string)}` };
    case "speaker_notes_changed":
      return { where: `${slide(x.slide_index)} notes`, what: "changed" };
    default:
      return { where: "Document", what: "changed" };
  }
}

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
