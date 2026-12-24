// The grid's readings of two builds (sheet-cell-edit-perf.mjs --mode dom) compared step by step: every cell the same.
//   node test/webkit-qa/sheet-cell-edit-dom-diff.mjs <before.json> <after.json>
import { readFileSync } from "node:fs";

const [a, b] = process.argv.slice(2).map((f) => JSON.parse(readFileSync(f, "utf8")));
let bad = 0;
let compared = 0;
for (const x of a.dom) {
  const y = b.dom.find((d) => d.engine === x.engine && d.view === x.view);
  const where = `${x.engine} ${x.view}`;
  if (!y) { console.log(`${where}: missing after`); bad++; continue; }
  if (x.steps.error || y.steps.error) { console.log(`${where}: error before=${x.steps.error ?? "-"} after=${y.steps.error ?? "-"}`); bad++; continue; }
  for (const [step, cells] of Object.entries(x.steps)) {
    const other = y.steps[step];
    compared++;
    if (!Array.isArray(cells) || !Array.isArray(other)) { console.log(`${where} ${step}: not read`); bad++; continue; }
    const diff = [];
    for (let i = 0; i < Math.max(cells.length, other.length); i++) if (cells[i] !== other[i]) diff.push({ before: cells[i], after: other[i] });
    if (diff.length) { bad++; console.log(`${where} ${step}: ${diff.length} cells differ, first ${JSON.stringify(diff.slice(0, 2))}`); }
    else console.log(`${where} ${step}: ${cells.length} cells identical`);
  }
}
console.log(`DOM_EQUIV ${bad ? "DIFF" : "SAME"} (${compared} steps compared)`);
process.exit(bad ? 1 : 0);
