// Summary statistics over a cell's measured runs.

/** The `p`th percentile (0..100) of `xs` by linear interpolation between closest ranks; null for none. */
export function percentile(xs, p) {
  const v = xs.filter((x) => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  if (v.length === 1) return v[0];
  const rank = (Math.min(100, Math.max(0, p)) / 100) * (v.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  return v[lo] + (v[hi] - v[lo]) * (rank - lo);
}

export function median(xs) {
  return percentile(xs, 50);
}

/** `{ median, p95, min, max, n }` of `xs`. */
export function summary(xs) {
  const v = xs.filter((x) => typeof x === "number" && Number.isFinite(x));
  if (!v.length) return { median: null, p95: null, min: null, max: null, n: 0 };
  return { median: median(v), p95: percentile(v, 95), min: Math.min(...v), max: Math.max(...v), n: v.length };
}

/** Throughput of `bytes` in `ms`: MB/s (10^6 bytes) and Mbps. */
export function throughput(bytes, ms) {
  if (!(ms > 0)) return { mbps: null, MBps: null };
  const MBps = bytes / 1e6 / (ms / 1000);
  return { MBps, mbps: MBps * 8 };
}

/** Rounds for tables and JSON: `digits` after the point, null stays null. */
export function round(x, digits = 2) {
  if (typeof x !== "number" || !Number.isFinite(x)) return x ?? null;
  const f = 10 ** digits;
  return Math.round(x * f) / f;
}
