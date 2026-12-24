// Selections in an Office file, turned into the anchors notes use (`cells`, `text`, `page`, `slide`), each checked
// with `validateSelector` so nothing the hub would refuse reaches the tray. Bare selectors cross the adapter boundary
// (`#10613` P1-2); the surface words them.
//
// No positional ids are written (`#10613` P2-3): DL-1A/DL-3A read `sheet_id` as the OOXML `sheetId` and `block_id` as
// the paragraph's `w14:paraId`, which the engine does not expose, so a sheet's index or the engine's paragraph counter
// would name a different place for an agent. Cells are anchored by sheet name; text by its words and their offsets.

import { validateSelector, type DeliverableSelector } from "../types";
import { a1Of } from "./engineClient";

function checked(selector: DeliverableSelector): DeliverableSelector | null {
  const c = validateSelector(selector);
  return c.ok ? c.selector : null;
}

/** A cell range on a sheet, with the first cell's shown value as the quote. */
export function anchorFromCells(sheetName: string, r0: number, c0: number, r1: number, c1: number, valueQuote?: string): DeliverableSelector | null {
  const sel: Extract<DeliverableSelector, { kind: "cells" }> = { kind: "cells", sheet_name: sheetName, range: a1Of(r0, c0, r1, c1) };
  const quote = valueQuote ? sliceCodePoints(valueQuote, 0, 4000) : "";
  if (quote.trim()) sel.value_quote = quote;
  return checked(sel);
}

/** Whether a UTF-16 offset falls between the two halves of a surrogate pair. */
function splitsPair(text: string, at: number): boolean {
  if (at <= 0 || at >= text.length) return false;
  const before = text.charCodeAt(at - 1);
  const after = text.charCodeAt(at);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
}

/** At most `most` code points of `text`, as a string. */
function sliceCodePoints(text: string, from: number, most: number): string {
  return [...text].slice(from, from + most).join("");
}

/**
 * Words selected inside one paragraph. `start`/`end` are UTF-16 offsets in the paragraph's text (what the
 * DOM's ranges count in), so the hub's `utf16_end - utf16_start == exact.length` holds by construction. The context
 * either side is at most 32 code points and never splits a surrogate pair (serde refuses a lone surrogate).
 */
export function anchorFromText(paragraph: string, start: number, end: number): DeliverableSelector | null {
  if (!(start >= 0 && end > start && end <= paragraph.length)) return null;
  if (splitsPair(paragraph, start) || splitsPair(paragraph, end)) return null;
  const exact = paragraph.slice(start, end);
  if (!exact.trim()) return null;
  const sel: Extract<DeliverableSelector, { kind: "text" }> = { kind: "text", exact, utf16_start: start, utf16_end: end };
  const before = [...paragraph.slice(0, start)];
  const prefix = before.slice(Math.max(0, before.length - 32)).join("");
  const suffix = sliceCodePoints(paragraph.slice(end), 0, 32);
  if (prefix) sel.prefix = prefix;
  if (suffix) sel.suffix = suffix;
  return checked(sel);
}

export function anchorForSlide(index: number): DeliverableSelector | null {
  return checked({ kind: "slide", slide_index: index });
}

/** The 0-based top-left cell of a cells anchor's range, for drawing its marker; null for whole rows or columns. */
export function anchorCell(range: string): { r: number; c: number } | null {
  const m = /^\$?([A-Za-z]{1,3})\$?([1-9][0-9]*)/.exec(range);
  if (!m) return null;
  let c = 0;
  for (const ch of m[1]!.toUpperCase()) c = c * 26 + (ch.charCodeAt(0) - 64);
  return { r: Number(m[2]) - 1, c: c - 1 };
}
