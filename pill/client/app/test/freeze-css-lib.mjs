// The spreadsheet's frozen-pane stylesheet (`freezeCss`, SpreadsheetEditor.tsx), what it is measured from
// (`measureFreeze`), and the selection's ring (`ringAt` and the sides each cell carries, `ring`), lifted out of the source as
// they stand and run on a sheet described here: no page for the text, a page of the caller's own for the measure. For
// sheets-parity.test.mjs and webkit-qa/freeze-layouts.mjs.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { loadMany } from "./ts.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src/deliverables/office/SpreadsheetEditor.tsx");

/** The declaration starting with `head`, to the line at its own indentation that closes it, as plain script. */
function lift(src, head) {
  const at = src.search(new RegExp(`\\n +${head.replace(/[$[\]():.*+?>"=^{}]/g, "\\$&")}`));
  if (at < 0) throw new Error(`not in the source: ${head}`);
  const indent = /^\n( +)/.exec(src.slice(at))[1];
  const end = new RegExp(`\\n${indent}(?:\\}\\)?|\\));\\n`).exec(src.slice(at));
  if (!end) throw new Error(`not closed: ${head}`);
  return ts.transpileModule(src.slice(at, at + end.index + end[0].length), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
}

export async function liftFreeze(file = "") {
  const src = readFileSync(file || SRC, "utf8");
  const [M] = await loadMany(["deliverables/office/sheetEditorModel"]);
  const names = ["createMemo", "freezeMergeRules", "mergeAt", "cellStyle", "frozen", "freezeAt", "sizeId", "hidden", "liveMerges", "styles", "cellAt", "extent", "gridlines"];
  const env = ({ merges = [], styles = [{}], at: cells = new Map(), frozen, measured, sizeId = "sz", extent = { rows: 40, cols: 18 }, hidden = new Set(), gridlines = true }) =>
    [(f) => { let v, had = false; return () => (had ? v : ((had = true), (v = f()))); }, M.freezeMergeRules, M.mergeAt, (s) => s ?? {}, () => frozen, () => measured, sizeId, () => hidden, () => merges, () => styles, (r, c) => (cells.has(`${r}:${c}`) ? [c, "", cells.get(`${r}:${c}`)] : undefined), () => extent, () => gridlines];
  // Not in a source from before it, which `freeze-layouts.mjs --src` may be given.
  const order = src.includes("const paneOrder = ") ? lift(src, "const paneOrder = createMemo(() => {") : "";
  const make = new Function(...names, `${order}${lift(src, "const freezeCss = createMemo(() => {")}\nreturn freezeCss();`);
  /** The panes' stylesheet for a sheet: its merges, each cell's style by `at` (`r:c` to its place in `styles`), its panes. */
  const css = (o) => make(...env(o));
  const ringOf = new Function(
    ...names,
    "sameData", "range", "focusCell", "gridEl", "mergeGrid", "tallest", "drawnRows",
    `${order}${lift(src, "const ringAt = createMemo(")}${lift(src, "const toFoot = (r: number, foot: number) => {")}
    const g = ringAt(), s = range(), f = focusCell(), out = new Map();
    for (const r of drawnRows()) for (let c = s.c0; c <= s.c1; c++) {
      if (r < s.r0 || r > s.r1 || mergeGrid().covered.has(r + ":" + c)) continue;
      const marks = () => ({ s0: s.c0, s1: s.c1, f: f.r0 === r ? f.c0 : -1, t: g.r0 === r ? 1 : 0, d: toFoot(r, g.r1), i: g.inside | (f.r0 === r ? g.at << 8 : 0) });
      const inSel = () => true, span = () => mergeGrid().spans.get(r + ":" + c);
      ${lift(src, "const ring = () => {")}
      out.set(r + ":" + c, ring());
    }
    return out;`,
  );
  /** Each picked cell's sides of the ring (`data-ring`) for a sheet as `css` has it, `sel` picked, `active` its active cell. */
  const ring = ({ sel, active = { r: sel.r0, c: sel.c0 }, rtl = false, ...o }) => {
    const { merges = [], extent = { rows: 40, cols: 18 }, hidden = new Set(), at = new Map(), styles = [{}] } = o;
    // A file's borders as the engine names them, each drawn as the variable `css` reads.
    const named = styles.map((s) => ({ ...s, ...Object.fromEntries([["borderTop", "--cb-t"], ["borderRight", "--cb-r"], ["borderBottom", "--cb-b"], ["borderLeft", "--cb-l"]].flatMap(([k, v]) => (s[v] ? [[k, s[v]]] : []))) }));
    const grid = M.mergeLayout(merges, extent, (r) => !hidden.has(r));
    const focus = M.mergeAt(merges, active.r, active.c) ?? { r0: active.r, c0: active.c, r1: active.r, c1: active.c };
    return ringOf(...env({ ...o, merges, extent, hidden, at, styles: named }), Object.is, () => sel, () => focus, () => ({ closest: () => (rtl ? {} : null) }), () => grid, () => Math.max(1, ...[...grid.spans.values()].map((x) => x.rows)), () => Array.from({ length: extent.rows }, (_, r) => r).filter((r) => !hidden.has(r)));
  };
  /** In a page: what `measureFreeze` reads off the grid drawn there. */
  const measure = new Function(
    "o",
    `${M.freezeOffsets.toString()}
    let got; const grid = document.querySelector(".dlv-grid"), untrack = (f) => f(), frozen = () => o.frozen, zoom = () => o.zoom, boxScale = () => 1, setFreezeAt = (v) => (got = v);
    ${lift(src, "const measureFreeze = () => {")}
    measureFreeze(); return got;`,
  );
  return { css, ring, measure };
}
