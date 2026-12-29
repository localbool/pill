// The spreadsheet's frozen-pane stylesheet (`freezeCss`, SpreadsheetEditor.tsx) and what it is measured from
// (`measureFreeze`), lifted out of the source as they stand and run on a sheet described here: no page for the text, a page
// of the caller's own for the measure. For sheets-parity.test.mjs and webkit-qa/freeze-layouts.mjs.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { loadMany } from "./ts.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src/deliverables/office/SpreadsheetEditor.tsx");

/** The declaration starting with `head` at the component's indentation, to the line that closes it, as plain script. */
function lift(src, head) {
  const at = src.indexOf(`\n  ${head}`);
  if (at < 0) throw new Error(`not in the source: ${head}`);
  const end = /\n  \}\)?;\n/.exec(src.slice(at));
  if (!end) throw new Error(`not closed: ${head}`);
  return ts.transpileModule(src.slice(at, at + end.index + end[0].length), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
}

export async function liftFreeze(file = "") {
  const src = readFileSync(file || SRC, "utf8");
  const [M] = await loadMany(["deliverables/office/sheetEditorModel"]);
  const names = ["frozen", "freezeAt", "sizeId", "hidden", "liveMerges", "styles", "cellAt", "extent", "gridlines"];
  const make = new Function("createMemo", "freezeMergeRules", "mergeAt", "cellStyle", ...names, `${lift(src, "const freezeCss = createMemo(() => {")}\nreturn freezeCss();`);
  /** The panes' stylesheet for a sheet: its merges, each cell's style by `at` (`r:c` to its place in `styles`), its panes. */
  const css = ({ merges = [], styles = [{}], at: cells = new Map(), frozen, measured, sizeId = "sz", extent = { rows: 40, cols: 18 }, hidden = new Set(), gridlines = true }) =>
    make((f) => f, M.freezeMergeRules, M.mergeAt, (s) => s ?? {}, () => frozen, () => measured, sizeId, () => hidden, () => merges, () => styles, (r, c) => (cells.has(`${r}:${c}`) ? [c, "", cells.get(`${r}:${c}`)] : undefined), () => extent, () => gridlines);
  /** In a page: what `measureFreeze` reads off the grid drawn there. */
  const measure = new Function(
    "o",
    `${M.freezeOffsets.toString()}
    let got; const grid = document.querySelector(".dlv-grid"), untrack = (f) => f(), frozen = () => o.frozen, zoom = () => o.zoom, boxScale = () => 1, setFreezeAt = (v) => (got = v);
    ${lift(src, "const measureFreeze = () => {")}
    measureFreeze(); return got;`,
  );
  return { css, measure };
}
