// The geometry of a reply's chart (`chart` block): ticks, scales, bars,
// lines, areas and a donut's arcs, worked out with no page, so the drawing
// is the same at any width and can be tested.

import "../i18n/catalogs/en/viz";
import { t } from "../i18n/t";

export type Kind = "bar" | "line" | "area" | "donut" | "stat";

export interface Series {
  name: string;
  values: number[];
}

export interface Spec {
  kind: Kind;
  title?: string;
  labels: string[];
  series: Series[];
  unit?: string;
  value?: number;
  delta?: number;
}

/** The most series drawn: a reply with more folds the rest into Other. */
export const SERIES_MOST = 6;

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** A block's JSON as a chart, or why it is not one. */
export function readSpec(raw: unknown): Spec | string {
  if (!raw || typeof raw !== "object") return "not a chart";
  const r = raw as Record<string, unknown>;
  const kind = r.kind;
  if (kind !== "bar" && kind !== "line" && kind !== "area" && kind !== "donut" && kind !== "stat") return "a chart's kind is bar, line, area, donut or stat";
  const labels = Array.isArray(r.labels) ? r.labels.map((l) => String(l)) : [];
  let series: Series[] = Array.isArray(r.series)
    ? r.series
        .filter((s): s is Record<string, unknown> => !!s && typeof s === "object")
        .map((s) => ({ name: String(s.name ?? ""), values: Array.isArray(s.values) ? s.values.map(num) : [] }))
    : [];
  if (kind !== "stat" && (!labels.length || !series.length)) return "a chart needs labels and a series";
  if (kind === "donut") series = series.slice(0, 1);
  if (series.length > SERIES_MOST) {
    const kept = series.slice(0, SERIES_MOST - 1);
    const rest = series.slice(SERIES_MOST - 1);
    kept.push({ name: t("viz.chart.other"), values: labels.map((_, i) => rest.reduce((t, s) => t + (s.values[i] ?? 0), 0)) });
    series = kept;
  }
  series = series.map((s) => ({ ...s, values: labels.map((_, i) => s.values[i] ?? 0) }));
  return {
    kind,
    ...(typeof r.title === "string" && r.title ? { title: r.title } : {}),
    labels,
    series,
    ...(typeof r.unit === "string" && r.unit ? { unit: r.unit } : {}),
    ...(typeof r.value === "number" ? { value: r.value } : {}),
    ...(typeof r.delta === "number" ? { delta: r.delta } : {}),
  };
}

/** Round ticks from 0 (or the lowest value, when below) to past the highest. */
export function ticks(lo: number, hi: number, most = 5): number[] {
  const min = Math.min(0, lo);
  const max = Math.max(0, hi);
  if (max === min) return [0, 1];
  const raw = (max - min) / Math.max(1, most - 1);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const out: number[] = [];
  for (let v = Math.floor(min / step) * step; v < max + step - 1e-9; v += step) out.push(Math.round(v / step) * step);
  if (out[out.length - 1]! < max) out.push(out[out.length - 1]! + step);
  return out;
}

/** A number short enough for an axis or a label. */
export function short(v: number, unit?: string): string {
  const a = Math.abs(v);
  const s = a >= 1e9 ? `${trim(v / 1e9)}B` : a >= 1e6 ? `${trim(v / 1e6)}M` : a >= 1e4 ? `${trim(v / 1e3)}k` : trim(v);
  if (!unit) return s;
  if (unit === "%") return `${s}%`;
  if (unit === "USD" || unit === "$") return `$${s}`;
  return `${s} ${unit}`;
}

function trim(v: number): string {
  const r = Math.abs(v) >= 100 ? Math.round(v) : Math.round(v * 10) / 10;
  return String(r);
}

export interface Frame {
  w: number;
  h: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export function frame(w: number, h: number, left = 40): Frame {
  return { w, h, left, right: 8, top: 8, bottom: 24 };
}

export function yScale(f: Frame, t: number[]) {
  const lo = t[0]!;
  const hi = t[t.length - 1]!;
  const span = hi - lo || 1;
  return (v: number) => f.top + (f.h - f.top - f.bottom) * (1 - (v - lo) / span);
}

export interface Bar {
  series: number;
  index: number;
  x: number;
  y: number;
  w: number;
  h: number;
  value: number;
}

/** Grouped bars: each label's band, one bar a series, 2px between bars. */
export function bars(spec: Spec, f: Frame, t: number[]): Bar[] {
  const y = yScale(f, t);
  const plot = f.w - f.left - f.right;
  const band = plot / spec.labels.length;
  const inner = band * 0.72;
  const n = spec.series.length;
  const gap = n > 1 ? 2 : 0;
  const bw = Math.max(2, (inner - gap * (n - 1)) / n);
  const out: Bar[] = [];
  spec.labels.forEach((_, i) => {
    const x0 = f.left + i * band + (band - inner) / 2;
    spec.series.forEach((s, k) => {
      const v = s.values[i] ?? 0;
      const top = y(Math.max(0, v));
      const base = y(Math.min(0, v));
      out.push({ series: k, index: i, x: x0 + k * (bw + gap), y: top, w: bw, h: Math.max(0, base - top), value: v });
    });
  });
  return out;
}

/** Where each label sits across, for lines and areas. */
export function xs(spec: Spec, f: Frame): number[] {
  const plot = f.w - f.left - f.right;
  const n = spec.labels.length;
  return spec.labels.map((_, i) => f.left + (n === 1 ? plot / 2 : (plot * i) / (n - 1)));
}

export function linePath(values: number[], x: number[], y: (v: number) => number): string {
  return values.map((v, i) => `${i ? "L" : "M"}${r(x[i]!)},${r(y(v))}`).join("");
}

export function areaPath(values: number[], x: number[], y: (v: number) => number): string {
  if (!values.length) return "";
  const base = y(0);
  return `${linePath(values, x, y)}L${r(x[values.length - 1]!)},${r(base)}L${r(x[0]!)},${r(base)}Z`;
}

const r = (v: number) => Math.round(v * 100) / 100;

export interface Arc {
  index: number;
  value: number;
  share: number;
  d: string;
}

/** A donut's arcs, from the top, clockwise, a small gap between each. */
export function arcs(values: number[], cx: number, cy: number, outer: number, inner: number): Arc[] {
  const pos = values.map((v) => Math.max(0, v));
  const total = pos.reduce((a, b) => a + b, 0);
  if (!total) return [];
  const gap = pos.filter((v) => v > 0).length > 1 ? 0.02 : 0;
  let at = -Math.PI / 2;
  const out: Arc[] = [];
  pos.forEach((v, index) => {
    if (!v) return;
    const share = v / total;
    const sweep = share * Math.PI * 2;
    const a0 = at + gap / 2;
    const a1 = at + sweep - gap / 2;
    at += sweep;
    if (share >= 0.9999) {
      // One whole ring: two halves, since an arc cannot end where it starts.
      const ring = (rad: number, dir: 0 | 1) => `M${r(cx)},${r(cy - rad)}A${rad},${rad} 0 1 ${dir} ${r(cx)},${r(cy + rad)}A${rad},${rad} 0 1 ${dir} ${r(cx)},${r(cy - rad)}Z`;
      out.push({ index, value: v, share, d: `${ring(outer, 1)}${ring(inner, 0)}` });
      return;
    }
    const p = (a: number, rad: number) => `${r(cx + rad * Math.cos(a))},${r(cy + rad * Math.sin(a))}`;
    const large = a1 - a0 > Math.PI ? 1 : 0;
    out.push({ index, value: v, share, d: `M${p(a0, outer)}A${outer},${outer} 0 ${large} 1 ${p(a1, outer)}L${p(a1, inner)}A${inner},${inner} 0 ${large} 0 ${p(a0, inner)}Z` });
  });
  return out;
}

/** Which label is nearest across, for the crosshair. */
export function nearest(x: number[], at: number): number {
  let best = 0;
  for (let i = 1; i < x.length; i++) if (Math.abs(x[i]! - at) < Math.abs(x[best]! - at)) best = i;
  return best;
}

/** The labels shown under the axis: every one that fits, the last always. */
export function shownLabels(count: number, plot: number, widest: number): number[] {
  const fit = Math.max(1, Math.floor(plot / Math.max(24, widest)));
  const step = Math.max(1, Math.ceil(count / fit));
  const out: number[] = [];
  for (let i = 0; i < count; i += step) out.push(i);
  if (out[out.length - 1] !== count - 1 && count - 1 - out[out.length - 1]! >= step / 2) out.push(count - 1);
  return out;
}
