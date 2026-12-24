// Selectors made and checked on this device, exactly as DL-1C's `DeliverableSelector::check` takes them
// (`crates/proto/src/deliverable.rs`): an adapter only ever hands the surface a selector that would pass the hub's own
// check. An optional text is left out rather than sent empty (DL-1C refuses an empty one; only a text range's `prefix`
// and `suffix` may be empty), and every text is well-formed UTF-16 (a lone surrogate would fail the hub's JSON read).
// Pure, no page: the tests load it as is.

import type { DeliverableSelector, NormalizedRect, SelectorOf } from "./types";

/** The largest integer a JS number holds exactly (2^53 - 1): times and frames stay at or under it. */
export const JS_MAX_SAFE_INT = 9_007_199_254_740_991;
export const SELECTOR_QUOTE_MOST = 4000;
export const SELECTOR_CONTEXT_MOST = 500;
export const SELECTOR_NAME_MOST = 256;
export const SELECTOR_DOM_MOST = 2000;
export const SELECTOR_KEY_MOST = 1024;
export const DELIVERABLE_PATH_MOST = 4096;
/** What a float may be off by at an edge. */
const EDGE = 1e-9;

/** A number held to `[0, 1]`; anything not finite is 0. */
export const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

/** Text cut to at most `most` characters (code points, as the hub counts them), NULs taken out. */
export function cut(text: string, most: number): string {
  const clean = text.replaceAll("\0", "");
  const chars = Array.from(clean);
  return chars.length <= most ? clean : chars.slice(0, most).join("");
}

/** A text's length in UTF-16 code units, as `utf16_start`/`utf16_end` count it (JS strings already are UTF-16). */
export const utf16Length = (text: string): number => text.length;

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/** Whether a text is well-formed UTF-16: no lone surrogate (`String.prototype.isWellFormed` where the engine has it). */
export function wellFormed(text: string): boolean {
  const native = (text as { isWellFormed?: () => boolean }).isWellFormed;
  if (typeof native === "function") return native.call(text);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (isHigh(c)) {
      if (!isLow(text.charCodeAt(i + 1))) return false;
      i++;
    } else if (isLow(c)) return false;
  }
  return true;
}

/** A slice's start moved forward off the second half of a surrogate pair, so the slice never begins mid-character. */
export function snapStart(text: string, i: number): number {
  return i > 0 && i < text.length && isLow(text.charCodeAt(i)) && isHigh(text.charCodeAt(i - 1)) ? i + 1 : i;
}

/** A slice's end moved back off the first half of a surrogate pair, so the slice never ends mid-character. */
export function snapEnd(text: string, j: number): number {
  return j > 0 && j < text.length && isHigh(text.charCodeAt(j - 1)) && isLow(text.charCodeAt(j)) ? j - 1 : j;
}

/** An optional text as a selector carries it: cut to `most`, or none when it would be empty or only spaces. */
function opt(text: string | null | undefined, most: number): string | undefined {
  if (!text || !text.trim()) return undefined;
  const c = cut(text, most);
  return c.trim() ? c : undefined;
}

/**
 * A region from two corners in `[0, 1]` (a drag, any direction): ordered, clamped and kept inside, so `x + w` and
 * `y + h` are at most 1.
 */
export function rectFrom(x0: number, y0: number, x1: number, y1: number): NormalizedRect {
  const ax = clamp01(Math.min(x0, x1));
  const ay = clamp01(Math.min(y0, y1));
  const bx = clamp01(Math.max(x0, x1));
  const by = clamp01(Math.max(y0, y1));
  return { x: ax, y: ay, w: Math.max(0, bx - ax), h: Math.max(0, by - ay) };
}

/** A point or a drag on an image or canvas as a `geometry` selector, each part in `[0, 1]`. */
export function geometrySelector(x0: number, y0: number, x1 = x0, y1 = y0, label?: string): SelectorOf<"geometry"> {
  const r = rectFrom(x0, y0, x1, y1);
  const l = opt(label, SELECTOR_NAME_MOST);
  return { kind: "geometry", ...r, ...(l ? { label: l } : {}) };
}

/** A page (0-based), and a region or quote on it, as a `page` selector. */
export function pageSelector(pageIndex: number, rect?: NormalizedRect | null, textQuote?: string | null): SelectorOf<"page"> {
  const page_index = Math.max(0, Math.floor(Number.isFinite(pageIndex) ? pageIndex : 0));
  const out: SelectorOf<"page"> = { kind: "page", page_index };
  if (rect) out.rect = rectFrom(rect.x, rect.y, rect.x + rect.w, rect.y + rect.h);
  const quote = textQuote?.trim();
  if (quote) out.text_quote = cut(quote, SELECTOR_QUOTE_MOST);
  return out;
}

/** Seconds (a media element's clock) as whole microseconds, held to `[0, 2^53 - 1]`. */
export function secondsToUs(seconds: number): number {
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  return Math.min(JS_MAX_SAFE_INT, Math.round(seconds * 1_000_000));
}

/** Microseconds as seconds, for a media element's `currentTime`. */
export const usToSeconds = (us: number): number => us / 1_000_000;

/** A moment, or a range (either order), of a recording as a `time` selector in whole microseconds. */
export function timeSelector(startS: number, endS?: number | null, extra: { track_id?: string; frame_index?: number } = {}): SelectorOf<"time"> {
  let start_us = secondsToUs(startS);
  let end_us = endS === undefined || endS === null ? undefined : secondsToUs(endS);
  if (end_us !== undefined && end_us < start_us) [start_us, end_us] = [end_us, start_us];
  const out: SelectorOf<"time"> = { kind: "time", start_us };
  if (end_us !== undefined && end_us !== start_us) out.end_us = end_us;
  const track = opt(extra.track_id, SELECTOR_NAME_MOST);
  if (track) out.track_id = track;
  if (extra.frame_index !== undefined && Number.isFinite(extra.frame_index) && extra.frame_index >= 0) {
    out.frame_index = Math.min(JS_MAX_SAFE_INT, Math.floor(extra.frame_index));
  }
  return out;
}

/** A point on a model in world space, with the surface normal and the camera (`[eye xyz, target xyz]`) it was seen from. */
export function modelSelector(
  world: readonly [number, number, number],
  normal?: readonly [number, number, number] | null,
  camera?: readonly [number, number, number, number, number, number] | null,
  meshPath?: string | null,
): SelectorOf<"model"> {
  const f = (v: number) => (Number.isFinite(v) ? v : 0);
  const out: SelectorOf<"model"> = { kind: "model", world_pos: [f(world[0]), f(world[1]), f(world[2])] };
  if (normal && normal.every(Number.isFinite) && normal.some((v) => v !== 0)) out.normal = [normal[0], normal[1], normal[2]];
  if (camera && camera.every(Number.isFinite)) out.camera = [camera[0], camera[1], camera[2], camera[3], camera[4], camera[5]];
  const mesh = opt(meshPath, DELIVERABLE_PATH_MOST);
  if (mesh) out.mesh_path = mesh;
  return out;
}

/** Lines of code (1-based, inclusive, either order) as a `code` selector. */
export function codeSelector(a: number, b: number, path?: string | null, snippetHash?: string | null): SelectorOf<"code"> {
  const lo = Math.max(1, Math.floor(Math.min(a, b)));
  const hi = Math.max(lo, Math.floor(Math.max(a, b)));
  const out: SelectorOf<"code"> = { kind: "code", start_line: lo, end_line: hi };
  const p = opt(path, DELIVERABLE_PATH_MOST);
  const h = opt(snippetHash, SELECTOR_NAME_MOST);
  if (p) out.path = p;
  if (h) out.snippet_hash = h;
  return out;
}

/** Up to this many UTF-16 units of context are kept on each side of a quote. */
export const CONTEXT_UNITS = 32;

/** Where a choice was made, when the source text holds the quote more than once. */
export type TextPlace =
  /** The exact UTF-16 offset in the source (an outline heading knows it). Only an exact hit counts. */
  | number
  /**
   * The chosen copy's place among the copies of the quote in what the reader sees (`of` copies there, the chosen one
   * the `occurrence`th, 0-based): trusted only when the source holds the same number of copies.
   */
  | { occurrence: number; of: number };

/**
 * Words chosen in a document as a `text` selector. `source` is the document's own text. Found there once, or the
 * copy `at` points at, the UTF-16 offsets are set (always spanning exactly `exact.length` units) with up to
 * `CONTEXT_UNITS` of the source around it, never cut through a surrogate pair. Found several times with nothing to
 * tell which, or not found, it is the quote alone, with `context` (what the reader saw around it) when given: a wrong
 * place is worse than none.
 */
export function textSelector(exact: string, source?: string | null, at?: TextPlace | null, context?: { prefix?: string; suffix?: string } | null): SelectorOf<"text"> | null {
  const quote = cut(exact, SELECTOR_QUOTE_MOST);
  if (!quote.trim() || !wellFormed(quote)) return null;
  const out: SelectorOf<"text"> = { kind: "text", exact: quote };
  const withContext = (prefix: string, suffix: string) => {
    const p = cut(prefix, SELECTOR_CONTEXT_MOST);
    const q = cut(suffix, SELECTOR_CONTEXT_MOST);
    if (p && wellFormed(p)) out.prefix = p;
    if (q && wellFormed(q)) out.suffix = q;
    return out;
  };
  const seen = () => {
    if (!context) return out;
    const p = context.prefix ?? "";
    const q = context.suffix ?? "";
    return withContext(p.slice(snapStart(p, Math.max(0, p.length - CONTEXT_UNITS))), q.slice(0, snapEnd(q, Math.min(q.length, CONTEXT_UNITS))));
  };
  if (!source) return seen();
  const hits: number[] = [];
  for (let i = source.indexOf(quote); i !== -1 && hits.length < 1000; i = source.indexOf(quote, i + 1)) hits.push(i);
  let start: number | undefined;
  if (hits.length === 1) start = hits[0];
  else if (typeof at === "number") start = hits.includes(at) ? at : undefined;
  else if (at && at.of === hits.length && at.occurrence >= 0 && at.occurrence < hits.length) start = hits[at.occurrence];
  if (start === undefined) return seen();
  const end = start + quote.length;
  out.utf16_start = start;
  out.utf16_end = end;
  return withContext(source.slice(snapStart(source, Math.max(0, start - CONTEXT_UNITS)), start), source.slice(end, snapEnd(source, Math.min(source.length, end + CONTEXT_UNITS))));
}

/** A 0-based column as letters (`0` is `A`, `26` is `AA`). */
export function columnName(index: number): string {
  let n = Math.max(0, Math.floor(index)) + 1;
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** The last column and row a sheet range may name (Excel's own limits, as DL-1C checks them). */
export const MAX_COLUMNS = 16_384;
export const MAX_ROWS = 1_048_576;

/**
 * Cells of a table (0-based data row and column, header not counted) as a `cells` selector in A1 notation. Row 1 is
 * the header when the table has one, so data row 0 is A1 row 2.
 */
export function cellsSelector(
  sheetName: string,
  from: { row: number; col: number },
  to: { row: number; col: number } = from,
  opts: { header?: boolean; valueQuote?: string | null } = {},
): SelectorOf<"cells"> | null {
  const off = opts.header === false ? 1 : 2;
  const r0 = Math.min(from.row, to.row) + off;
  const r1 = Math.max(from.row, to.row) + off;
  const c0 = Math.min(from.col, to.col);
  const c1 = Math.max(from.col, to.col);
  if (r0 < 1 || c0 < 0 || r1 > MAX_ROWS || c1 >= MAX_COLUMNS) return null;
  const a = `${columnName(c0)}${r0}`;
  const b = `${columnName(c1)}${r1}`;
  const name = cut(sheetName.trim() || "Sheet1", SELECTOR_NAME_MOST);
  const out: SelectorOf<"cells"> = { kind: "cells", sheet_name: name, range: a === b ? a : `${a}:${b}` };
  // A cell that holds only spaces is no quote (DL-1C refuses an empty `value_quote`).
  const quote = opt(opts.valueQuote, SELECTOR_QUOTE_MOST);
  if (quote) out.value_quote = quote;
  return out;
}

/** A record (a JSON row) by its table and primary key, and a column of it, as a `record` selector. */
export function recordSelector(table: string, primaryKey: string, column?: string | null): SelectorOf<"record"> | null {
  const t = cut(table.trim(), SELECTOR_NAME_MOST);
  const k = cut(primaryKey, SELECTOR_KEY_MOST);
  if (!t || !k.trim()) return null;
  const out: SelectorOf<"record"> = { kind: "record", table: t, primary_key: k };
  const col = opt(column, SELECTOR_NAME_MOST);
  if (col) out.column = col;
  return out;
}

// ------------------------------------------------------------------ check

const chars = (s: string): number => Array.from(s).length;

function bounded(text: unknown, what: string, most: number, mayBeEmpty: boolean): string | null {
  if (typeof text !== "string") return `${what} is text`;
  if (text.includes("\0")) return `${what} holds a NUL character`;
  if (!wellFormed(text)) return `${what} holds a broken character (a lone UTF-16 surrogate)`;
  if (!mayBeEmpty && !text.trim()) return `${what} cannot be empty`;
  if (chars(text) > most) return `${what} is longer than ${most} characters`;
  return null;
}
/** An optional text: absent, or present and not empty (DL-1C `bounded_opt`). */
const boundedOpt = (text: unknown, what: string, most: number): string | null => (text === undefined ? null : bounded(text, what, most, false));
/** A text range's context: absent, or present and possibly empty. */
const contextOpt = (text: unknown, what: string, most: number): string | null => (text === undefined ? null : bounded(text, what, most, true));

const isUint = (v: unknown, most = 0xffff_ffff): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= most;
const unit = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;

function region(x: unknown, y: unknown, w: unknown, h: unknown): string | null {
  if (![x, y, w, h].every(unit)) return "a region is in [0, 1]";
  if ((x as number) + (w as number) > 1 + EDGE || (y as number) + (h as number) > 1 + EDGE) return "a region stays inside [0, 1]";
  return null;
}
const finiteN = (v: unknown, n: number): boolean => Array.isArray(v) && v.length === n && v.every((x) => typeof x === "number" && Number.isFinite(x));

/** Whether a range is in A1 notation (`C14`, `C14:F18`, `B:D`, `3:5`), as DL-1C's `is_a1_range`. */
export function isA1Range(range: string): boolean {
  const column = (part: string): string | null => {
    const p = part.startsWith("$") ? part.slice(1) : part;
    const m = /^[A-Za-z]{1,3}/.exec(p);
    if (!m) return null;
    const value = Array.from(m[0].toUpperCase()).reduce((n, c) => n * 26 + (c.charCodeAt(0) - 64), 0);
    return value <= MAX_COLUMNS ? p.slice(m[0].length) : null;
  };
  const row = (part: string): boolean => {
    const p = part.startsWith("$") ? part.slice(1) : part;
    if (!/^\d{1,7}$/.test(p)) return false;
    const n = Number(p);
    return n >= 1 && n <= MAX_ROWS;
  };
  const cell = (p: string) => {
    const rest = column(p);
    return rest !== null && row(rest);
  };
  const wholeColumn = (p: string) => column(p) === "";
  const r = range.trim();
  const i = r.indexOf(":");
  if (i === -1) return cell(r);
  const a = r.slice(0, i);
  const b = r.slice(i + 1);
  return (cell(a) && cell(b)) || (wholeColumn(a) && wholeColumn(b)) || (row(a) && row(b));
}

/** A column's letters as its 0-based index (`A` is 0, `AA` is 26); -1 when they are not letters. */
export function columnIndex(letters: string): number {
  if (!/^[A-Za-z]{1,3}$/.test(letters)) return -1;
  return Array.from(letters.toUpperCase()).reduce((n, c) => n * 26 + (c.charCodeAt(0) - 64), 0) - 1;
}

/**
 * The 0-based, inclusive cell bounds an A1 range names (`$` marks ignored). A whole column (`B:D`) spans every row, a
 * whole row (`3:5`) every column; rows here are A1's own (row 1 is the first line, the header where there is one).
 */
export function a1Bounds(range: string): { r0: number; r1: number; c0: number; c1: number } | null {
  if (!isA1Range(range)) return null;
  const one = (p: string): { r: number | null; c: number | null } => {
    const m = /^\$?([A-Za-z]*)\$?(\d*)$/.exec(p.trim());
    if (!m) return { r: null, c: null };
    return { c: m[1] ? columnIndex(m[1]) : null, r: m[2] ? Number(m[2]) - 1 : null };
  };
  const [a, b = a] = range.trim().split(":") as [string, string?];
  const p = one(a);
  const q = one(b!);
  const r0 = Math.min(p.r ?? 0, q.r ?? 0);
  const r1 = p.r === null || q.r === null ? MAX_ROWS - 1 : Math.max(p.r, q.r);
  const c0 = Math.min(p.c ?? 0, q.c ?? 0);
  const c1 = p.c === null || q.c === null ? MAX_COLUMNS - 1 : Math.max(p.c, q.c);
  return { r0, r1, c0, c1 };
}

/** What a selector lacks or holds wrongly, in words; null when the hub would take it. */
export function checkSelector(s: DeliverableSelector): string | null {
  switch (s.kind) {
    case "cells":
      return boundedOpt(s.sheet_id, "a sheet's id", SELECTOR_NAME_MOST) ?? bounded(s.sheet_name, "a sheet's name", SELECTOR_NAME_MOST, false) ?? (isA1Range(s.range) ? null : `\`${s.range}\` is not an A1 range`) ?? boundedOpt(s.value_quote, "a quoted value", SELECTOR_QUOTE_MOST);
    case "text": {
      const e =
        boundedOpt(s.block_id, "a block's id", SELECTOR_NAME_MOST) ??
        bounded(s.exact, "the exact text", SELECTOR_QUOTE_MOST, false) ??
        contextOpt(s.prefix, "the text before", SELECTOR_CONTEXT_MOST) ??
        contextOpt(s.suffix, "the text after", SELECTOR_CONTEXT_MOST);
      if (e) return e;
      const a = s.utf16_start;
      const b = s.utf16_end;
      if ((a === undefined) !== (b === undefined)) return "a text range gives both `utf16_start` and `utf16_end`, or neither";
      if (a === undefined || b === undefined) return null;
      if (!isUint(a) || !isUint(b)) return "text offsets are whole numbers";
      if (b < a) return "a text range ends at or after it starts";
      return b - a === utf16Length(s.exact) ? null : "a text range spans the exact text in UTF-16 units";
    }
    case "slide":
      if (!isUint(s.slide_index)) return "a slide index is a whole number from 0";
      return boundedOpt(s.slide_id, "a slide's id", SELECTOR_NAME_MOST) ?? boundedOpt(s.shape_id, "a shape's id", SELECTOR_NAME_MOST) ?? (s.rect ? region(s.rect.x, s.rect.y, s.rect.w, s.rect.h) : null);
    case "page":
      if (!isUint(s.page_index)) return "a page index is a whole number from 0";
      return (s.rect ? region(s.rect.x, s.rect.y, s.rect.w, s.rect.h) : null) ?? boundedOpt(s.text_quote, "a quoted text", SELECTOR_QUOTE_MOST);
    case "time": {
      const ints = [s.start_us, s.end_us, s.frame_index].filter((v) => v !== undefined);
      if (!ints.every((v) => isUint(v, JS_MAX_SAFE_INT))) return `times and frames are whole numbers at most ${JS_MAX_SAFE_INT}`;
      if (s.end_us !== undefined && s.end_us < s.start_us) return "a time range ends at or after it starts";
      return boundedOpt(s.track_id, "a track's id", SELECTOR_NAME_MOST);
    }
    case "geometry":
      return region(s.x, s.y, s.w, s.h) ?? boundedOpt(s.label, "a region's label", SELECTOR_NAME_MOST);
    case "model":
      if (!finiteN(s.world_pos, 3)) return "`world_pos` is three finite numbers";
      if (s.normal !== undefined && (!finiteN(s.normal, 3) || s.normal.every((v) => v === 0))) return "`normal` is three finite numbers, not all zero";
      if (s.camera !== undefined && !finiteN(s.camera, 6)) return "`camera` is six finite numbers";
      return boundedOpt(s.mesh_path, "a mesh's path", DELIVERABLE_PATH_MOST);
    case "dom":
      return bounded(s.css_selector, "a CSS selector", SELECTOR_DOM_MOST, false) ?? boundedOpt(s.xpath, "an XPath", SELECTOR_DOM_MOST) ?? boundedOpt(s.text_quote, "a quoted text", SELECTOR_QUOTE_MOST);
    case "code":
      if (!isUint(s.start_line) || !isUint(s.end_line)) return "code lines are whole numbers";
      if (s.start_line === 0) return "code lines count from 1";
      if (s.end_line < s.start_line) return "code lines end at or after they start";
      return boundedOpt(s.path, "a code file's path", DELIVERABLE_PATH_MOST) ?? boundedOpt(s.snippet_hash, "a snippet's hash", SELECTOR_NAME_MOST);
    case "record":
      return bounded(s.table, "a table's name", SELECTOR_NAME_MOST, false) ?? bounded(s.primary_key, "a record's primary key", SELECTOR_KEY_MOST, false) ?? boundedOpt(s.column, "a column's name", SELECTOR_NAME_MOST);
    case "whole":
      return null;
  }
}

/** Hands a selector on only when the hub would take it: the one guard every adapter's `onSelectAnchor` goes through. */
export function emitIfValid(s: DeliverableSelector | null, emit: (s: DeliverableSelector) => void): boolean {
  if (!s || checkSelector(s) !== null) return false;
  emit(s);
  return true;
}

/** A short, stable, non-cryptographic hash of a snippet (FNV-1a over UTF-16 units), as `snippet_hash`. */
export function snippetHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `fnv1a:${h.toString(16).padStart(8, "0")}`;
}

/** Microseconds as `m:ss.mmm` (or `h:mm:ss.mmm`), for a timestamp readout. */
export function formatUs(us: number): string {
  const total = Math.max(0, Math.floor(us / 1000));
  const ms = total % 1000;
  const s = Math.floor(total / 1000) % 60;
  const m = Math.floor(total / 60_000) % 60;
  const h = Math.floor(total / 3_600_000);
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  return `${h > 0 ? `${h}:` : ""}${mm}:${String(s).padStart(2, "0")}.${String(ms).padStart(3, "0")}`;
}

/**
 * `mtime_ns` as the wire has it (a decimal string or a bigint), kept opaque: only ever compared as the same text, never
 * turned into a JS number (which would round nanoseconds away past 2^53).
 */
export function sameMtime(a: string | bigint | null | undefined, b: string | bigint | null | undefined): boolean {
  if (a === null || a === undefined || b === null || b === undefined) return false;
  return String(a) === String(b);
}
