// The marks an editing session places, kept as live objects until Save (as Acrobat and Preview keep annotations):
// each placed mark is one staged op named by an `oid`, and every later change to it (a move, a resize, new words, a
// new size, colour or stroke, a delete) is a new undo step naming the same `oid`. Resolving the steps gives each object
// as it stands now, in the order it was first placed; the engine is handed that list with the names taken off.
//
// Framework-free geometry, in page space (points from the page's top-left, y down): each object's box, its handles,
// and the move, resize, nudge, restyle and duplicate that make its next op. Tested with no page.

import { sentences } from "../around";
import { LIVE_OBJECT_OPS, PAGE_STRUCTURE_OPS, type PdfLiveOp, type PdfOp, type PdfStagedOp, type Point, type Rect, type Rgb } from "./pdfTypes";
import "../../i18n/catalogs/en/deliverables";
import { t } from "../../i18n/t";

/** A live object: its name, the op that makes it as it stands now, and its page. */
export interface PdfObject {
  oid: string;
  op: PdfLiveOp & { oid: string };
  page: number;
}

/** Where a selected object can be taken hold of: its corners and edges, or an arrow's two ends. */
export type PdfHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "from" | "to";

export interface PdfObjectStyle {
  color?: Rgb;
  size?: number;
  align?: 0 | 1 | 2;
  width?: number;
  /** Ink's nib: 1 a pen, below it a marker the page reads through. */
  opacity?: number;
}

type Size = { width: number; height: number };

const r2 = (n: number) => Math.round(n * 100) / 100;
const MIN_SIDE = 8;

/** A short name for an object without its own words (`oid`s are never shown). */
export function newOid(): string {
  const rnd = typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function" ? Array.from(crypto.getRandomValues(new Uint32Array(2)), (n) => n.toString(36)).join("") : Math.random().toString(36).slice(2);
  return `o${Date.now().toString(36)}${rnd}`.slice(0, 24);
}

// ------------------------------------------------------------------------------------------------ resolving steps

/**
 * Every staged op as the steps leave it, oldest first: an op naming an object already placed stands in its place (its
 * first position kept), a `drop` takes the object away, and ops with no name stay as they were staged.
 */
export function resolveOps(steps: readonly { ops: readonly PdfStagedOp[] }[]): PdfLiveOp[] {
  const out: (PdfLiveOp | null)[] = [];
  const at = new Map<string, number>();
  for (const s of steps)
    for (const o of s.ops) {
      const oid = (o as { oid?: string }).oid;
      if (o.op === "drop") {
        const i = oid === undefined ? undefined : at.get(oid);
        if (i !== undefined) {
          out[i] = null;
          at.delete(oid!);
        }
        continue;
      }
      if (oid !== undefined) {
        const i = at.get(oid);
        if (i !== undefined) {
          out[i] = o;
          continue;
        }
        at.set(oid, out.length);
      }
      out.push(o);
    }
  return out.filter((o): o is PdfLiveOp => o !== null);
}

/**
 * The ops as the engine takes them: the editor's names left off, and every drawn stroke (ink, a drawn signature) as
 * the smooth line the editor draws (`smoothInkStroke`), so a saved stroke is the curve that was on screen, never the
 * chain of chords between the pointer's samples. The editor keeps the samples themselves (moved, resized, undone).
 */
export function engineOps(ops: readonly PdfLiveOp[]): PdfOp[] {
  return ops.map((o) => {
    let out: PdfOp = o;
    if ("oid" in o) {
      const { oid: _oid, ...rest } = o;
      out = rest as PdfOp;
    }
    if (out.op === "ink") return { ...out, strokes: out.strokes.map((s) => smoothInkStroke(s)) };
    if (out.op === "signature" && out.ink.kind === "strokes") return { ...out, ink: { ...out.ink, strokes: out.ink.strokes.map((s) => smoothInkStroke(s)) } };
    return out;
  });
}

// ------------------------------------------------------------------------------------------------ smooth strokes

/** The most points a saved stroke keeps: a tenth of the engine's own cap (20,000 a stroke). */
export const INK_MAX_POINTS = 2000;
/** How far, in points, a saved stroke may stray from the curve drawn on screen. */
const INK_TOLERANCE = 0.1;
/** The most pieces one curve between two midpoints is cut into. */
const INK_MOST_STEPS = 16;
/** A curve shorter than this (in points) is kept a straight piece: no eye tells it from the curve. */
const INK_SHORT = 2;

/**
 * A stroke as `inkPath` draws it, cut into straight pieces fine enough to pass for the curve (within a tenth of a
 * point): straight to the first midpoint, each quadratic curve through the next midpoint with the sample between as its
 * control, straight to the last sample. A curve that is short (under 2pt) or nearly straight stays one piece. No
 * points, one (a dot) and two (a line) are kept as they are. A marathon stroke past `max` points is walked again at
 * even steps along its length, ends kept, so it stays smooth and within the engine's cap.
 */
export function smoothInkStroke(points: readonly Point[], opts: { max?: number; tolerance?: number } = {}): Point[] {
  const max = Math.max(2, Math.floor(opts.max ?? INK_MAX_POINTS));
  const tol = opts.tolerance ?? INK_TOLERANCE;
  const n = points.length;
  if (n <= 2) return points.map((p) => [p[0], p[1]] as Point);
  const out: Point[] = [];
  const push = (x: number, y: number) => {
    const p: Point = [r2(x), r2(y)];
    const last = out.at(-1);
    if (!last || last[0] !== p[0] || last[1] !== p[1]) out.push(p);
  };
  const mid = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const first = points[0]!;
  push(first[0], first[1]);
  let from = mid(first, points[1]!);
  push(from[0], from[1]);
  for (let i = 1; i < n - 1; i++) {
    const c = points[i]!;
    const to = mid(c, points[i + 1]!);
    // A quadratic strays from its chord by at most |a - 2c + b| / 4; cut into k pieces, by that over k².
    const bend = Math.hypot(from[0] - 2 * c[0] + to[0], from[1] - 2 * c[1] + to[1]);
    const long = Math.hypot(to[0] - from[0], to[1] - from[1]) + bend / 2;
    const k = long < INK_SHORT || bend / 4 <= tol ? 1 : Math.min(INK_MOST_STEPS, Math.ceil(Math.sqrt(bend / (4 * tol))));
    for (let j = 1; j <= k; j++) {
      const t = j / k;
      const u = 1 - t;
      push(u * u * from[0] + 2 * u * t * c[0] + t * t * to[0], u * u * from[1] + 2 * u * t * c[1] + t * t * to[1]);
    }
    from = to;
  }
  const last = points[n - 1]!;
  push(last[0], last[1]);
  return out.length > max ? resampled(out, max) : out;
}

/** A polyline walked again at `count` even steps along its length, its two ends kept. */
function resampled(line: readonly Point[], count: number): Point[] {
  const along = [0];
  for (let i = 1; i < line.length; i++) along.push(along[i - 1]! + Math.hypot(line[i]![0] - line[i - 1]![0], line[i]![1] - line[i - 1]![1]));
  const total = along.at(-1)!;
  if (total === 0) return [line[0]!, line.at(-1)!].map((p) => [p[0], p[1]] as Point);
  const out: Point[] = [];
  let seg = 1;
  for (let j = 0; j < count; j++) {
    const d = (total * j) / (count - 1);
    while (seg < line.length - 1 && along[seg]! < d) seg++;
    const a = line[seg - 1]!;
    const b = line[seg]!;
    const span = along[seg]! - along[seg - 1]!;
    const t = span > 0 ? Math.min(1, Math.max(0, (d - along[seg - 1]!) / span)) : 0;
    out.push([r2(a[0] + (b[0] - a[0]) * t), r2(a[1] + (b[1] - a[1]) * t)]);
  }
  return out;
}

export const isLiveObject = (o: PdfLiveOp): o is PdfLiveOp & { oid: string } => typeof o.oid === "string" && LIVE_OBJECT_OPS.has(o.op);

/** The last op that changes which pages there are or how they turn (-1: none). */
export function lastPageChange(ops: readonly PdfLiveOp[]): number {
  for (let i = ops.length - 1; i >= 0; i--) if (PAGE_STRUCTURE_OPS.has(ops[i]!.op)) return i;
  return -1;
}

/**
 * Whether op `i` is drawn and handled by the editor itself: a named object placed after the last page change. One
 * placed before it is settled into the page (drawn by the engine, as the file's own marks are) until a save, since the
 * pages under it have moved, turned or been cropped since.
 */
export const isHeldLive = (ops: readonly PdfLiveOp[], i: number, last = lastPageChange(ops)) => i > last && isLiveObject(ops[i]!);

/** The live objects, oldest first (later ones are drawn over earlier ones). */
export function liveObjects(ops: readonly PdfLiveOp[]): PdfObject[] {
  const last = lastPageChange(ops);
  const out: PdfObject[] = [];
  ops.forEach((o, i) => {
    if (isHeldLive(ops, i, last)) out.push({ oid: (o as { oid: string }).oid, op: o as PdfObject["op"], page: pageOf(o) });
  });
  return out;
}

/** The page an object is on. */
export function pageOf(o: PdfLiveOp): number {
  if (o.op === "redact") return o.areas[0]?.page ?? 0;
  return "page" in o && typeof o.page === "number" ? o.page : 0;
}

// ------------------------------------------------------------------------------------------------ boxes

const HELVETICA_BOLD: Readonly<Record<string, number>> = {
  A: 0.722, B: 0.722, C: 0.722, D: 0.722, E: 0.667, F: 0.611, G: 0.778, H: 0.722, I: 0.278, J: 0.556, K: 0.722, L: 0.611, M: 0.833,
  N: 0.722, O: 0.778, P: 0.667, Q: 0.778, R: 0.722, S: 0.667, T: 0.611, U: 0.722, V: 0.667, W: 0.944, X: 0.667, Y: 0.667, Z: 0.611, " ": 0.278,
};

/** A stamp's words in ems of its bold face (its widest line). */
export function stampEms(text: string): number {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const ems = (l: string) => [...l.toUpperCase()].reduce((n, ch) => n + (HELVETICA_BOLD[ch] ?? (/[0-9]/.test(ch) ? 0.556 : 0.6)), 0);
  return Math.max(1, ...lines.map(ems));
}

/** The engine's stamp: its words sized to fill `width` inside a box; its font size and height (matched to the engine). */
export function stampMetrics(text: string, width: number): { font: number; height: number; lines: number } {
  const lines = Math.max(1, text.split("\n").filter((l) => l.trim()).length);
  const font = width / (stampEms(text) + 1.146);
  return { font, height: font * (1.796 + (lines - 1) * 1.2), lines };
}

function bounds(points: readonly Point[]): Rect {
  if (points.length === 0) return [0, 0, 0, 0];
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  return [x0, y0, x1, y1];
}

const union = (rs: readonly Rect[]): Rect => bounds(rs.flatMap((r) => [[r[0], r[1]] as Point, [r[2], r[3]] as Point]));

/** The note's icon: 20 points square from where it was placed (as the engine draws it). */
export const NOTE_SIZE = 20;

/** An object's box on its page. */
export function boxOf(o: PdfLiveOp): Rect {
  switch (o.op) {
    case "highlight":
    case "underline":
    case "strike":
      return union(o.rects);
    case "note":
      return [o.at[0], o.at[1], o.at[0] + NOTE_SIZE, o.at[1] + NOTE_SIZE];
    case "ink":
      return bounds(o.strokes.flat());
    case "rect":
    case "text_box":
    case "signature":
      return o.rect;
    case "arrow":
      return bounds([o.from, o.to]);
    case "stamp": {
      const h = stampMetrics(o.text, o.width).height;
      return [o.center[0] - o.width / 2, o.center[1] - h / 2, o.center[0] + o.width / 2, o.center[1] + h / 2];
    }
    case "redact":
      return union(o.areas.flatMap((a) => a.rects));
    default:
      return [0, 0, 0, 0];
  }
}

/** Marks that stay on their words: chosen, restyled and deleted, never moved. */
export const canMove = (o: PdfLiveOp) => !["highlight", "underline", "strike"].includes(o.op);

/** Where a selected object can be resized from. */
export function handlesOf(o: PdfLiveOp): PdfHandle[] {
  switch (o.op) {
    case "redact":
      // One box on one page (what the editor draws) resizes; anything wider moves only, never collapsed to one box.
      return o.areas.length === 1 && o.areas[0]!.rects.length === 1 ? ["nw", "n", "ne", "e", "se", "s", "sw", "w"] : [];
    case "text_box":
    case "rect":
    case "ink":
      return ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
    case "signature":
    case "stamp":
      return ["nw", "ne", "se", "sw"];
    case "arrow":
      return ["from", "to"];
    default:
      return [];
  }
}


/**
 * The handles a box shows at the size it is drawn: its corners always (an arrow its ends), an edge's middle handle only
 * where that edge is long enough for it to stand clear of the corners (Preview's rule), so a small box never wears a
 * cluster of handles.
 */
export function shownHandles(all: readonly PdfHandle[], box: Rect, scale: number, coarse: boolean): PdfHandle[] {
  const least = coarse ? 88 : 48;
  const w = (box[2] - box[0]) * scale;
  const h = (box[3] - box[1]) * scale;
  return all.filter((x) => (x === "n" || x === "s" ? w >= least : x === "e" || x === "w" ? h >= least : true));
}

/** Objects whose words are typed (re-edited with a double click). */
export const hasWords = (o: PdfLiveOp) => o.op === "text_box" || o.op === "note";

// ------------------------------------------------------------------------------------------------ changes

const mapPoint = (p: Point, f: (p: Point) => Point): Point => f(p).map(r2) as Point;
const mapRect = (r: Rect, f: (p: Point) => Point): Rect => {
  const a = f([r[0], r[1]]);
  const b = f([r[2], r[3]]);
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])].map(r2) as Rect;
};

/** Every point of an op passed through `f` (a move or a scale). */
function mapOp(o: PdfLiveOp, f: (p: Point) => Point): PdfLiveOp {
  switch (o.op) {
    case "highlight":
    case "underline":
    case "strike":
      return { ...o, rects: o.rects.map((r) => mapRect(r, f)) };
    case "note":
      return { ...o, at: mapPoint(o.at, f) };
    case "ink":
      return { ...o, strokes: o.strokes.map((s) => s.map((p) => mapPoint(p, f))) };
    case "rect":
    case "text_box":
    case "signature":
      return { ...o, rect: mapRect(o.rect, f) };
    case "arrow":
      return { ...o, from: mapPoint(o.from, f), to: mapPoint(o.to, f) };
    case "stamp":
      return { ...o, center: mapPoint(o.center, f) };
    case "redact":
      return { ...o, areas: o.areas.map((a) => ({ ...a, rects: a.rects.map((r) => mapRect(r, f)) })) };
    default:
      return o;
  }
}

/** The move `d` kept so the object's box stays on the page. */
export function clampDelta(box: Rect, d: Point, page?: Size): Point {
  if (!page) return d;
  return [Math.max(-box[0], Math.min(page.width - box[2], d[0])), Math.max(-box[1], Math.min(page.height - box[3], d[1]))];
}

/** The object moved by `d` points, kept on the page. */
export function translated(o: PdfLiveOp, d: Point, page?: Size): PdfLiveOp {
  const [dx, dy] = clampDelta(boxOf(o), d, page);
  if (dx === 0 && dy === 0) return o;
  return mapOp(o, ([x, y]) => [x + dx, y + dy]);
}

/** A box resized from `handle` by `d`, its opposite side held; `aspect` keeps width over height (corners only). */
export function resizedBox(box: Rect, handle: PdfHandle, d: Point, page?: Size, aspect?: number): Rect {
  let [x0, y0, x1, y1] = box;
  if (handle.includes("w")) x0 += d[0];
  if (handle.includes("e")) x1 += d[0];
  if (handle.includes("n")) y0 += d[1];
  if (handle.includes("s")) y1 += d[1];
  // Pulled past the other side: it stays the smallest size, the held side where it was.
  if (x1 - x0 < MIN_SIDE) handle.includes("w") ? (x0 = x1 - MIN_SIDE) : (x1 = x0 + MIN_SIDE);
  if (y1 - y0 < MIN_SIDE) handle.includes("n") ? (y0 = y1 - MIN_SIDE) : (y1 = y0 + MIN_SIDE);
  if (aspect && aspect > 0 && handle.length === 2) {
    const w = x1 - x0;
    const h = w / aspect;
    if (handle.includes("n")) y0 = y1 - h;
    else y1 = y0 + h;
  }
  if (page) {
    // Held on the page: the moving sides stop at its edges (an aspect-held box shrinks to fit).
    const fit = (lo: number, hi: number, max: number) => [Math.max(0, lo), Math.min(max, hi)] as const;
    [x0, x1] = fit(x0, x1, page.width);
    [y0, y1] = fit(y0, y1, page.height);
    if (aspect && aspect > 0 && handle.length === 2) {
      const w = Math.min(x1 - x0, (y1 - y0) * aspect);
      const h = w / aspect;
      if (handle.includes("w")) x0 = x1 - w;
      else x1 = x0 + w;
      if (handle.includes("n")) y0 = y1 - h;
      else y1 = y0 + h;
    }
  }
  return [x0, y0, x1, y1].map(r2) as Rect;
}

/** The object resized from `handle` by `d` points (an arrow's end moved), kept on the page. */
export function resized(o: PdfLiveOp, handle: PdfHandle, d: Point, page?: Size): PdfLiveOp {
  const clampPt = (p: Point): Point => (page ? [Math.max(0, Math.min(page.width, p[0])), Math.max(0, Math.min(page.height, p[1]))] : p).map(r2) as Point;
  if (o.op === "arrow") {
    if (handle === "from") return { ...o, from: clampPt([o.from[0] + d[0], o.from[1] + d[1]]) };
    if (handle === "to") return { ...o, to: clampPt([o.to[0] + d[0], o.to[1] + d[1]]) };
    return o;
  }
  if (handle === "from" || handle === "to") return o;
  const box = boxOf(o);
  const w = box[2] - box[0];
  const h = box[3] - box[1];
  const keep = o.op === "signature" || o.op === "stamp" ? w / (h || 1) : undefined;
  const next = resizedBox(box, handle, d, page, keep);
  switch (o.op) {
    case "rect":
    case "text_box":
    case "signature":
      return { ...o, rect: next };
    case "redact":
      if (o.areas.length !== 1 || o.areas[0]!.rects.length !== 1) return o;
      return { ...o, areas: [{ page: o.areas[0]!.page, rects: [next] }] };
    case "stamp": {
      const width = r2(next[2] - next[0]);
      return { ...o, width, center: [r2((next[0] + next[2]) / 2), r2((next[1] + next[3]) / 2)] as Point };
    }
    case "ink": {
      // Every point scaled from the old box into the new one.
      const sx = w > 0 ? (next[2] - next[0]) / w : 1;
      const sy = h > 0 ? (next[3] - next[1]) / h : 1;
      return mapOp(o, ([x, y]) => [next[0] + (x - box[0]) * sx, next[1] + (y - box[1]) * sy]);
    }
    default:
      return o;
  }
}

/** What can be restyled on an object: its colour, a text box's size and alignment, a stroke's width, ink's nib. */
export function styleOf(o: PdfLiveOp): PdfObjectStyle {
  const s: PdfObjectStyle = {};
  if ("color" in o && o.color) s.color = o.color;
  if (o.op === "text_box") {
    s.size = o.size ?? 12;
    s.align = o.align ?? 0;
  }
  if (o.op === "ink" || o.op === "rect" || o.op === "arrow") s.width = o.width ?? 2;
  if (o.op === "ink") s.opacity = o.opacity ?? 1;
  return s;
}

/** Which style controls apply to an object. */
export function stylesFor(o: PdfLiveOp | null | undefined): { color: boolean; size: boolean; align: boolean; width: boolean; opacity: boolean } {
  const op = o?.op;
  return {
    color: !!op && op !== "redact",
    size: op === "text_box",
    align: op === "text_box",
    width: op === "ink" || op === "rect" || op === "arrow",
    opacity: op === "ink",
  };
}

/**
 * The object with a new style; whatever doesn't apply to it is left alone. A text box keeps its words in view: a larger
 * size grows its box to hold every line (`measure`, the words' width in points at a size, wraps them as the engine
 * does; without it the lines it held stay as many), never shrinks it, and keeps it on the page.
 */
export function restyled(o: PdfLiveOp, s: PdfObjectStyle, page?: Size, measure?: TextMeasure): PdfLiveOp {
  const ok = stylesFor(o);
  const next: Record<string, unknown> = { ...o };
  if (s.color && ok.color) next.color = s.color;
  if (s.size !== undefined && ok.size) next.size = clampSize(s.size);
  if (s.align !== undefined && ok.align) next.align = s.align;
  if (s.width !== undefined && ok.width) next.width = Math.max(0.5, Math.min(24, s.width));
  // The engine takes 0.05 to 1; a pen's full ink is left unsaid, as a stroke drawn with it was placed.
  if (s.opacity !== undefined && ok.opacity) {
    const a = Math.max(0.05, Math.min(1, s.opacity));
    if (a >= 1) delete next.opacity;
    else next.opacity = a;
  }
  if (o.op === "text_box" && next.size !== (o.size ?? 12)) {
    const before = o.size ?? 12;
    const held = Math.max(1, Math.round((o.rect[3] - o.rect[1] - TEXT_PAD * 2) / (before * TEXT_LEADING)));
    return fitTextBox(next as Extract<PdfLiveOp, { op: "text_box" }>, page, measure, held);
  }
  return next as PdfLiveOp;
}

/** The width of `text` set at `size` points, in points (the browser measures Helvetica; tests give their own). */
export type TextMeasure = (text: string, size: number) => number;

/** Words wrapped into lines no wider than `width` at `size` (greedy, as the engine wraps a text box). */
export function wrappedLines(text: string, size: number, width: number, measure: TextMeasure): number {
  let lines = 0;
  for (const para of text.split("\n")) {
    const words = para.split(/ +/).filter(Boolean);
    let line = "";
    lines += 1;
    for (const w of words) {
      const next = line ? `${line} ${w}` : w;
      if (line && measure(next, size) > width) {
        lines += 1;
        line = w;
      } else line = next;
    }
  }
  return Math.max(1, lines);
}

/** A text box grown (never shrunk) to hold its words at its size, kept on the page. */
export function fitTextBox(o: Extract<PdfLiveOp, { op: "text_box" }>, page?: Size, measure?: TextMeasure, atLeastLines = 1): PdfLiveOp {
  const size = o.size ?? 12;
  const inner = o.rect[2] - o.rect[0] - TEXT_PAD * 2;
  const lines = Math.max(atLeastLines, measure ? wrappedLines(o.text, size, inner, measure) : 1);
  const want = textBoxHeight(lines, size);
  if (o.rect[3] - o.rect[1] >= want) return o;
  let y0 = o.rect[1];
  let y1 = y0 + want;
  if (page && y1 > page.height) {
    y1 = page.height;
    y0 = Math.max(0, y1 - want);
  }
  return { ...o, rect: [o.rect[0], r2(y0), o.rect[2], r2(y1)] };
}

// ------------------------------------------------------------------------------------------------ what the engine takes

/**
 * Characters a text box can be set in: the engine sets text boxes in Helvetica (WinAnsi), so beyond line breaks,
 * ASCII and Latin-1 it takes only these (measured on `pill-pdf-wasm`). Notes take any text.
 */
const TEXT_EXTRAS = new Set([0x20ac, 0x2013, 0x2014, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2026, 0x2122]);
export function unsupportedChar(text: string): string | null {
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if (c === 0x0a || (c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff) || TEXT_EXTRAS.has(c)) continue;
    return ch;
  }
  return null;
}

/** Typed words as a text box keeps them: tabs as spaces, every line break one `\n`. */
export const typedWords = (text: string) => text.replace(/\r\n?/g, "\n").replace(/\t/g, "    ");

export const PDF_OBJECT_WORDS = {
  unsupported: (ch: string): string => sentences(t("deliverables.pdf.cantHold", { ch }), PDF_OBJECT_WORDS.useNote),
  /** What `unsupported` suggests: left unsaid where no note can be placed (a conflict). */
  get useNote(): string { return t("deliverables.pdf.useNote"); },
  get shortArrow() { return t("deliverables.pdf.shortArrow"); },
} as const;

/** Why the engine would refuse this mark, said before it is staged (null: it takes it). */
export function liveRefusal(o: PdfLiveOp): string | null {
  if (o.op === "text_box") {
    const ch = unsupportedChar(o.text);
    return ch ? PDF_OBJECT_WORDS.unsupported(ch) : null;
  }
  if (o.op === "arrow" && Math.hypot(o.to[0] - o.from[0], o.to[1] - o.from[1]) < 1) return PDF_OBJECT_WORDS.shortArrow;
  return null;
}

/** A copy of the object a little down and to the right, under a new name, kept on the page. */
export function duplicated(o: PdfLiveOp, oid: string, page?: Size, by = 12): PdfLiveOp {
  const box = boxOf(o);
  // Near the page's far edge the copy goes up and to the left instead, so it never lands on the original.
  const dx = page && box[2] + by > page.width ? -by : by;
  const dy = page && box[3] + by > page.height ? -by : by;
  return { ...mapOp(o, ([x, y]) => [x + dx, y + dy]), oid } as PdfLiveOp;
}

// ------------------------------------------------------------------------------------------------ text

export const TEXT_SIZES: readonly number[] = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 40, 48];
export const TEXT_PAD = 2;
export const TEXT_LEADING = 1.2;
export const clampSize = (n: number) => Math.max(6, Math.min(96, Math.round(n)));

/** A text box's height for `lines` of words at `size` points (the engine's own leading and padding). */
export const textBoxHeight = (lines: number, size: number) => r2(TEXT_PAD * 2 + Math.max(1, lines) * size * TEXT_LEADING);

/** The next size on the stepper (`+` or `-`): the preset past this one, or one point at the ends. */
export function steppedSize(now: number, up: boolean): number {
  const next = up ? TEXT_SIZES.find((s) => s > now) : [...TEXT_SIZES].reverse().find((s) => s < now);
  return clampSize(next ?? now + (up ? 1 : -1));
}

/** One object's words in Undo's menu ("Move text box"). */
export function objectWord(o: PdfLiveOp): string {
  switch (o.op) {
    case "text_box":
      return t("deliverables.pdf.object.textBox");
    case "note":
      return t("deliverables.pdf.object.note");
    case "ink":
      return t("deliverables.pdf.object.drawing");
    case "rect":
      return t("deliverables.pdf.object.box");
    case "arrow":
      return t("deliverables.pdf.object.arrow");
    case "stamp":
      return t("deliverables.pdf.object.stamp");
    case "signature":
      return t("deliverables.pdf.object.signature");
    case "redact":
      return t("deliverables.pdf.object.redaction");
    case "highlight":
      return t("deliverables.pdf.object.highlight");
    case "underline":
      return t("deliverables.pdf.object.underline");
    case "strike":
      return t("deliverables.pdf.object.strike");
    default:
      return t("deliverables.pdf.object.mark");
  }
}
