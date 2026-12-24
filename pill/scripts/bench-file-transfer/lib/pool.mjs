// Several result files of one code (run.mjs JSON, e.g. the rounds ab.sh alternates with another code) as one: each
// cell's runs pooled, its summary made again over all of them, and its counts and cost those of the run whose $/GiB is
// the median one (cost is not tied to speed, so it is not taken from the median-speed run). The idle probe of the
// round whose lone reads billed the median.
//
//   node lib/pool.mjs --out=results/ab-phase2.json results/ab-p2-r1.json results/ab-p2-r2.json results/ab-p2-r3.json

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { summarize } from "../run.mjs";

const middle = (xs, by) => [...xs].sort((a, b) => by(a) - by(b))[Math.floor((xs.length - 1) / 2)];

export function pool(results) {
  if (!results.length) throw new Error("nothing to pool");
  const cells = new Map();
  for (const res of results) {
    for (const c of res.cells ?? []) {
      const key = `${c.transport} ${c.direction} ${c.size}`;
      const at = cells.get(key);
      if (at) at.runs.push(...c.runs);
      else cells.set(key, { ...c, runs: [...c.runs] });
    }
  }
  for (const c of cells.values()) {
    c.summary = summarize(c.runs);
    const costed = c.runs.filter((r) => r.cost && Number.isFinite(r.cost.usd_per_gib));
    if (costed.length) {
      const mid = middle(costed, (r) => r.cost.usd_per_gib);
      c.summary.cost = mid.cost;
      if (mid.do) c.summary.do = mid.do;
    }
    c.rounds = results.length;
  }
  const idles = results.map((r) => r.idle).filter(Boolean);
  const first = results[0];
  return {
    ...first,
    run_id: `${first.run_id}+${results.length - 1}`,
    pooled_from: results.map((r) => r.run_id),
    cells: [...cells.values()],
    idle: idles.length ? middle(idles, (x) => x.lone?.do_billable_ms ?? 0) : undefined,
    idle_rounds: idles,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const out = process.argv.find((a) => a.startsWith("--out="))?.slice(6);
  const files = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const pooled = pool(files.map((f) => JSON.parse(readFileSync(f, "utf8"))));
  if (out) writeFileSync(out, JSON.stringify(pooled, null, 1));
  else process.stdout.write(JSON.stringify(pooled));
}
