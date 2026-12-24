// Rung-by-rung comparison of several result files (run.mjs JSON), for the hillclimb report:
//
//   node lib/compare.mjs baseline=results/baseline-79e5935.json rung1=results/rung1-….json … [--out=results/phase1.md]
//
// One row per transport, direction and size found in any file; per rung its median MB/s (speedup over the first
// file's, the baseline), and its $/GiB where the cell has a cost. Cells a rung did not measure are "—".

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { sizeLabel } from "./payload.mjs";

const f = (x, d = 2) => (typeof x === "number" && Number.isFinite(x) ? x.toFixed(d) : "—");
const usd = (x) => (typeof x === "number" && Number.isFinite(x) ? (x >= 0.01 ? `$${x.toFixed(3)}` : `$${x.toPrecision(3)}`) : "—");

const ORDER = ["lan", "tailscale-local", "tailscale-wan", "pill-link-eu", "pill-link-dubai", "r2-eu", "r2-dubai", "pill-link-live", "pill-link-cal"];

/** `[{ label, res }]` into rows `{ transport, direction, size, by: { label: cell } }`, in a stable order. */
export function joinCells(runs) {
  const rows = new Map();
  for (const { label, res } of runs) {
    for (const c of res.cells ?? []) {
      const key = `${c.transport} ${c.direction} ${c.size}`;
      let row = rows.get(key);
      if (!row) rows.set(key, (row = { transport: c.transport, direction: c.direction, size: c.size, by: {} }));
      row.by[label] = c;
    }
  }
  const rank = (t) => (ORDER.includes(t) ? ORDER.indexOf(t) : ORDER.length);
  return [...rows.values()].sort((a, b) => rank(a.transport) - rank(b.transport) || a.transport.localeCompare(b.transport) || a.direction.localeCompare(b.direction) || a.size - b.size);
}

/** The Markdown comparison of `runs` (the first is the baseline every speedup is over). */
export function compareMarkdown(runs) {
  const labels = runs.map((r) => r.label);
  const base = labels[0];
  const rows = joinCells(runs);
  const out = [];
  out.push(`# File transfer hillclimb — ${labels.join(" → ")}`);
  out.push("");
  for (const r of runs) out.push(`- **${r.label}**: \`${r.res.run_id}\` · pill \`${r.res.env?.pill_commit ?? "?"}\` · pill-link \`${r.res.env?.pill_link_commit ?? "?"}\``);
  out.push("");
  out.push("## MB/s (median), speedup over " + base);
  out.push("");
  out.push(`| Transport | Dir | Size | ${labels.join(" | ")} |`);
  out.push(`|---|---|---|${labels.map(() => "---").join("|")}|`);
  for (const row of rows) {
    const b = row.by[base]?.summary.MBps.median;
    const cells = labels.map((l) => {
      const c = row.by[l];
      if (!c) return "—";
      const v = c.summary.MBps.median;
      const capped = c.runs?.some((x) => x.capped) ? "\\*" : "";
      const sha = c.runs?.every((x) => x.capped || x.integrity?.pass) ? "" : " ✗SHA";
      const up = l !== base && typeof b === "number" && b > 0 && typeof v === "number" ? ` (×${f(v / b, 1)})` : "";
      return `${f(v)}${capped}${up}${sha}`;
    });
    out.push(`| ${row.transport} | ${row.direction} | ${sizeLabel(row.size)} | ${cells.join(" | ")} |`);
  }
  const costed = rows.filter((row) => labels.some((l) => row.by[l]?.summary.cost));
  if (costed.length) {
    out.push("");
    out.push("## Cloudflare $/GiB (median run)");
    out.push("");
    out.push(`| Transport | Dir | Size | ${labels.join(" | ")} |`);
    out.push(`|---|---|---|${labels.map(() => "---").join("|")}|`);
    for (const row of costed) {
      out.push(`| ${row.transport} | ${row.direction} | ${sizeLabel(row.size)} | ${labels.map((l) => usd(row.by[l]?.summary.cost?.usd_per_gib)).join(" | ")} |`);
    }
  }
  out.push("");
  out.push("\\* capped at --max-seconds-per-cell: measured MB/s, wall extrapolated. ✗SHA: an integrity failure.");
  out.push("");
  return out.join("\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const outArg = args.find((a) => a.startsWith("--out="));
  const runs = args
    .filter((a) => !a.startsWith("--"))
    .map((a) => {
      const eq = a.indexOf("=");
      const [label, path] = eq > 0 ? [a.slice(0, eq), a.slice(eq + 1)] : [a, a];
      return { label, res: JSON.parse(readFileSync(path, "utf8")) };
    });
  const md = compareMarkdown(runs);
  if (outArg) writeFileSync(outArg.slice(6), md);
  process.stdout.write(md);
}
