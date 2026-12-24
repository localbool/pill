// Percentiles and frame rates, the same way client/app/bench/switch.mjs counts them.

export function dist(xs) {
  const v = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  const q = (p) => (v.length ? v[Math.min(v.length - 1, Math.floor(v.length * p))] : null);
  const r = (x) => (x === null ? null : +x.toFixed(1));
  return { n: v.length, p50: r(q(0.5)), p95: r(q(0.95)), p99: r(q(0.99)), max: r(v.length ? v[v.length - 1] : null) };
}

/** Frames per second over a list of frame times (ms), and how many frames were long. */
export function fps(frames, longMs = 50) {
  const v = frames.filter((x) => Number.isFinite(x) && x > 0);
  const total = v.reduce((a, b) => a + b, 0);
  return { frames: v.length, fps: v.length && total ? +((1000 * v.length) / total).toFixed(1) : null, longFrames: v.filter((f) => f > longMs).length, worstMs: v.length ? +Math.max(...v).toFixed(1) : null };
}

/** Each SLO: `{ metric, op, limit }` against a flat object; the ones that do not hold. */
export function checkSlos(values, slos) {
  const broken = [];
  for (const s of slos) {
    const v = values[s.metric];
    if (v === null || v === undefined || !Number.isFinite(v)) {
      if (s.required) broken.push({ ...s, value: v ?? null, why: "not measured" });
      continue;
    }
    const ok = s.op === "<" ? v < s.limit : s.op === "<=" ? v <= s.limit : s.op === ">=" ? v >= s.limit : s.op === ">" ? v > s.limit : v === s.limit;
    if (!ok) broken.push({ ...s, value: v });
  }
  return broken;
}
