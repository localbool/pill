// Pure helpers the code, Markdown and media adapters share: a Markdown document cut into prose and fenced Mermaid
// diagrams, its outline from its headings, a waveform's peaks, and line-range picking. No page: the tests load it.

import type { OutlineItem } from "./types";
import { textSelector } from "./selectors";

export type MdPart = { t: "md"; text: string; start: number } | { t: "mermaid"; source: string; start: number };

const FENCE = /^( {0,3})(`{3,}|~{3,})[ \t]*([^\s`]*)[^\n]*$/;

/**
 * A Markdown document as its prose and its ```` ```mermaid ```` diagrams, in order, each with its UTF-16 offset in the
 * document. Other fenced blocks stay in the prose (an unclosed fence runs to the end, as CommonMark reads it). Blank
 * lines alone (between two diagrams, before the first, after the last) are no part: an empty one would be drawn as a
 * gap of its own.
 */
export function splitMermaid(src: string): MdPart[] {
  const parts: MdPart[] = [];
  const lines = src.split("\n");
  let at = 0;
  let proseStart = 0;
  let prose = "";
  let i = 0;
  const flush = () => {
    if (prose.trim()) parts.push({ t: "md", text: prose, start: proseStart });
    prose = "";
  };
  while (i < lines.length) {
    const line = lines[i]!;
    const m = FENCE.exec(line);
    if (m) {
      const fence = m[2]!;
      const lang = m[3]!.toLowerCase();
      const open = at;
      let j = i + 1;
      let pos = at + line.length + 1;
      const body: string[] = [];
      let closed = false;
      while (j < lines.length) {
        const l = lines[j]!;
        if (new RegExp(`^ {0,3}${fence[0] === "`" ? "`" : "~"}{${fence.length},}\\s*$`).test(l)) {
          closed = true;
          break;
        }
        body.push(l);
        pos += l.length + 1;
        j++;
      }
      const block = lines.slice(i, closed ? j + 1 : j).join("\n");
      if (lang === "mermaid") {
        flush();
        parts.push({ t: "mermaid", source: body.join("\n"), start: open });
        proseStart = pos + (closed ? lines[j]!.length + 1 : 0);
      } else {
        if (!prose) proseStart = open;
        prose += block + (j + 1 < lines.length || !closed ? "\n" : "");
      }
      at = pos + (closed ? lines[j]!.length + 1 : 0);
      i = closed ? j + 1 : j;
      continue;
    }
    if (!prose) proseStart = at;
    prose += line + (i + 1 < lines.length ? "\n" : "");
    at += line.length + 1;
    i++;
  }
  flush();
  return parts;
}

/** A heading's text as a reader sees it: inline marks (`**`, `_`, `` ` ``, links) taken off. */
const plainHeading = (s: string): string =>
  s
    .replace(/\s+#+\s*$/, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~]/g, "")
    .trim();

/** A Markdown document's outline: its ATX headings (`#` to `######`) outside fenced blocks, each pointing at its text. */
export function markdownOutline(src: string): OutlineItem[] {
  const out: OutlineItem[] = [];
  let fence: string | null = null;
  let at = 0;
  for (const line of src.split("\n")) {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (fence === null) fence = f[1]![0]!;
      else if (f[1]![0] === fence) fence = null;
    } else if (fence === null) {
      const h = /^ {0,3}(#{1,6})[ \t]+(.+)$/.exec(line);
      if (h) {
        const title = plainHeading(h[2]!);
        if (title) {
          const textAt = at + line.indexOf(h[2]!);
          const sel = textSelector(h[2]!.replace(/\s+#+\s*$/, ""), src, textAt);
          out.push({ id: `h${out.length}`, title, depth: h[1]!.length, ...(sel ? { selector: sel } : {}) });
        }
      }
    }
    at += line.length + 1;
  }
  return out;
}

/**
 * A waveform's bars from decoded samples: `bars` peaks, each the largest magnitude in its slice of the (first)
 * channel, in `[0, 1]`. Strides over long slices so a long file stays quick.
 */
export function peaksOf(samples: ArrayLike<number>, bars: number): number[] {
  const n = Math.max(1, Math.floor(bars));
  const out = new Array<number>(n).fill(0);
  const len = samples.length;
  if (len === 0) return out;
  const per = len / n;
  for (let b = 0; b < n; b++) {
    const from = Math.floor(b * per);
    const to = Math.min(len, Math.max(from + 1, Math.floor((b + 1) * per)));
    const step = Math.max(1, Math.floor((to - from) / 512));
    let peak = 0;
    for (let i = from; i < to; i += step) {
      const v = Math.abs(samples[i] ?? 0);
      if (v > peak) peak = v;
    }
    out[b] = Math.min(1, peak);
  }
  return out;
}

/** Plain bars where a waveform can't be decoded (too large, or the browser can't): a steady, quiet shape, not data. */
export function fallbackPeaks(bars: number): number[] {
  return Array.from({ length: Math.max(1, Math.floor(bars)) }, (_, i) => 0.35 + 0.15 * Math.sin(i * 0.7) * Math.sin(i * 0.13));
}

/** A position along a timeline (`x` of `width`) as seconds of `duration`, held inside it. */
export function seekAt(x: number, width: number, duration: number): number {
  if (!(width > 0) || !(duration > 0) || !Number.isFinite(x)) return 0;
  return Math.min(duration, Math.max(0, (x / width) * duration));
}

/** The playback rates offered, slowest to fastest. */
export const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;

/** A line range picked by click and shift-click: a click starts a new range, a shift-click stretches the last one. */
export function pickLines(prev: { start: number; end: number } | null, line: number, shift: boolean): { start: number; end: number } {
  const l = Math.max(1, Math.floor(line));
  if (!shift || !prev) return { start: l, end: l };
  return { start: Math.min(prev.start, l), end: Math.max(prev.start, l) };
}

/** Lines `start..end` (1-based, inclusive) of a text. */
export function linesOf(text: string, start: number, end: number): string {
  return text.split("\n").slice(Math.max(0, start - 1), Math.max(0, end)).join("\n");
}

/**
 * Where a choice sits among the copies of its quote in what the reader sees: `full` is the drawn text, `start` the
 * choice's UTF-16 offset in it. Null when the quote is not there at that offset (nothing to count by).
 */
export function renderedOccurrence(full: string, exact: string, start: number): { occurrence: number; of: number } | null {
  if (!exact) return null;
  const hits: number[] = [];
  for (let i = full.indexOf(exact); i !== -1 && hits.length < 1000; i = full.indexOf(exact, i + 1)) hits.push(i);
  const occurrence = hits.indexOf(start);
  return occurrence === -1 ? null : { occurrence, of: hits.length };
}

/**
 * The scale a PDF page's canvas is drawn at: the device's pixel ratio, or less when that would make more than
 * `maxPixels` pixels (then CSS scales the canvas up to the page's size: softer, never blank).
 */
export function canvasScale(cssWidth: number, cssHeight: number, dpr: number, maxPixels: number): number {
  const ratio = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const area = Math.max(1, cssWidth) * Math.max(1, cssHeight);
  return Math.min(ratio, Math.sqrt(maxPixels / area));
}

/** From this width a PDF's tool row holds its Find field on its one line, under a finger too and with what it found beside it (px). */
export const PDF_FIND_INLINE_MIN = 760;

/**
 * Whether a PDF's Find is asked for by its glyph (the field then a second line, drawn only while it is asked for) rather
 * than standing in the row: always on a phone, and wherever the row is too narrow to hold the field beside the pages and
 * the zoom (the Side Panel, a tablet upright, a side of Compare). A row not yet measured is taken as narrow: a row with
 * the glyph is one line at any width, so the row never changes its height once it is measured.
 */
export function pdfFindOnAsk(placement: string, rowWidth: number): boolean {
  return placement === "mobile" || !(rowWidth >= PDF_FIND_INLINE_MIN);
}

/** A diff hunk's line ranges, as `@pierre/diffs` reads them (`additionStart`/`deletionStart` are 1-based lines). */
export type HunkRange = { additionStart?: number; additionCount?: number; deletionStart?: number; deletionCount?: number };

/**
 * Which side of a diff a note on line `line` sits on: the new side where that line is in a hunk's new lines, else the
 * old side where it is among its old ones (a note made on a removed line), else the new side.
 */
export function diffSide(hunks: readonly HunkRange[] | undefined, line: number): "additions" | "deletions" {
  const within = (start?: number, count?: number) => start !== undefined && count !== undefined && line >= start && line < start + count;
  if (!hunks?.length) return "additions";
  if (hunks.some((h) => within(h.additionStart, h.additionCount))) return "additions";
  if (hunks.some((h) => within(h.deletionStart, h.deletionCount))) return "deletions";
  return "additions";
}
