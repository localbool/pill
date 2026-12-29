// A card's marks as geometry (d3-shape, ISC): the line and its area through the points, the ring's slices. Pure numbers
// and path strings, so the app draws them in Solid, the mini-app kit in plain elements, and nothing here reads a page.
// A plot is `W` wide whatever the card is (its SVG stretches, its strokes do not), and marks laid over it stand at
// fractions of it, so a card needs no measuring and draws the same before and after it is laid out.

import { arc, area, curveMonotoneX, line } from "d3-shape";

export const W = 1000;

export interface Scale {
  lo: number;
  hi: number;
  /** A value's place from the top, 0 to 1 of the plot's height. */
  y: (v: number) => number;
}
/** Room over the highest point and under the lowest, as fractions of the plot. */
export function scaleOf(values: readonly number[], also: readonly number[] = [], top = 0.08, foot = 0.1): Scale {
  const all = [...values, ...also].filter(Number.isFinite);
  const lo = all.length ? Math.min(...all) : 0;
  const hi = all.length ? Math.max(...all) : 1;
  // By halves: the distance between two huge values of either sign is past the largest number there is.
  const span = hi / 2 - lo / 2;
  return { lo, hi, y: (v) => (span > 0 ? top + (1 - top - foot) * (1 - (v / 2 - lo / 2) / span) : 0.5) };
}

/** The line and the area under it. Evenly spaced, as the hub's own: a weekend is no gap in a price. */
export function paths(values: readonly number[], s: Scale, h: number): { line: string; area: string } {
  if (!values.length) return { line: "", area: "" };
  const vs = values.length === 1 ? [values[0]!, values[0]!] : values;
  const x = (_: number, i: number) => (i / (vs.length - 1)) * W;
  const y = (v: number) => s.y(v) * h;
  return {
    line: line<number>().defined(Number.isFinite).x(x).y(y).curve(curveMonotoneX).digits(1)(vs as number[]) ?? "",
    area: area<number>().defined(Number.isFinite).x(x).y0(h).y1(y).curve(curveMonotoneX).digits(1)(vs as number[]) ?? "",
  };
}

/** A bar from nothing to its value, as fractions of the plot from its top: up from zero, or down from it. */
export function bar(v: number, s: Scale): { top: number; height: number } {
  const [zero, end] = [s.y(0), s.y(v)];
  return { top: Math.min(zero, end), height: Math.abs(zero - end) };
}

/** `values` as `n` of them, evenly along the line: two ranges of different lengths then have as many points to move between. */
export function resample(values: readonly number[], n: number): number[] {
  if (n < 1) return [];
  if (values.length < 2 || n < 2) return Array.from({ length: n }, () => values[0] ?? 0);
  return Array.from({ length: n }, (_, i) => {
    const at = (i / (n - 1)) * (values.length - 1);
    const a = Math.floor(at);
    const b = Math.min(values.length - 1, a + 1);
    return values[a]! * (1 - (at - a)) + values[b]! * (at - a);
  });
}

/** The point nearest a fraction of the plot's width. */
export const nearestAt = (f: number, n: number): number => Math.max(0, Math.min(n - 1, Math.round(f * (n - 1))));

/** A ring's slices, from the top and clockwise, a gap of the card's own tone between them; a sliver is still seen. */
export function ring(shares: readonly number[], inner: number, outer: number): string[] {
  const total = shares.reduce((a, b) => a + b, 0) || 1;
  const live = shares.filter((s) => s > 0).length;
  const least = 0.012;
  const lifted = shares.map((s) => (s > 0 ? Math.max(s / total, least) : 0));
  const sum = lifted.reduce((a, b) => a + b, 0) || 1;
  const draw = arc<{ a: number; b: number }>()
    .innerRadius(inner)
    .outerRadius(outer)
    .startAngle((d) => d.a)
    .endAngle((d) => d.b)
    .padAngle(live > 1 ? 0.035 : 0)
    .padRadius(outer)
    .cornerRadius(live > 1 ? 4 : 0)
    .digits(2);
  let at = 0;
  return lifted.map((s) => {
    const a = at;
    at += (s / sum) * Math.PI * 2;
    return s > 0 ? (draw({ a, b: at }) ?? "") : "";
  });
}
