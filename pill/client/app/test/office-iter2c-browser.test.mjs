// Deliverables Iter 2C (Sheets & Docs 1E ops wiring). On the real engine (the prebuilt `pill_office_wasm_bg.wasm`,
// through the editor's own `OfficeEditSession`): every Sheets 1E op the spreadsheet editor stages (borders, Merge and
// Unmerge, frozen panes, column widths and row heights at the pixel, font family and size, Delete sheet, never the last)
// and every Docs 1E op the document editor stages (font family and highlight, line spacing and indent, Insert table and
// horizontal rule, table rows and columns) round-trips and reads back, one undo step each; and the Iter 3E table
// contract's safety half (a cut or absent cell is never written; an uncut one only by its exact text). In the app
// (CHROME set, the hub built): a workbook's font, size, fill, borders, Merge, Freeze, a column dragged wider and Delete
// sheet, each staged from the toolbar or a menu and read back in the grid and the toolbar; a document's Insert table,
// its row and column controls, a horizontal rule, a font, a highlight, line spacing and indent. With ITER2C_SHOTS=<folder>,
// the 4-layer gate's pictures: Desktop 1440×900, iPad Landscape 1194×834 and Portrait 834×1194 and Phone 390×844 (a
// finger), Dark and Light, of a styled workbook and a document with a table, read back from the files themselves.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inflateRawSync, inflateSync } from "node:zlib";
import { zipEntries, zipOf } from "./zip.mjs";
import { loadMany } from "./ts.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const OFFICE = resolve(here, "../src/deliverables/office");
const WASM = resolve(OFFICE, "wasm/pill_office_wasm_bg.wasm");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const [W, JR, S, O, M, D] = await loadMany([
  "deliverables/office/wasmClient",
  "deliverables/office/opJournal",
  "deliverables/office/editSession",
  "deliverables/office/officeOps",
  "deliverables/office/sheetEditorModel",
  "deliverables/office/docModel",
]);

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const sel = (r0, c0, r1 = r0, c1 = c0) => ({ r0, c0, r1, c1 });

// ------------------------------------------------------------------------------------------------- the real engine

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) };
}
const KEY = { deliverableId: "del_2c", baseRevisionId: "rev_1", baseSha256: "ef".repeat(32) };

async function engine() {
  const glue = await import(pathToFileURL(resolve(OFFICE, "wasm/pill_office_wasm.js")).href);
  glue.initSync({ module: readFileSync(WASM) });
  const refusalOf = (e) => (typeof e === "object" && e && "code" in e ? new W.OfficeRefusal(e) : e);
  return {
    glue,
    engine: {
      async inspectDocument(bytes) {
        try {
          return glue.inspect_document(bytes);
        } catch (e) {
          throw refusalOf(e);
        }
      },
      async applyOperationsDetailed(bytes, batch) {
        try {
          return glue.apply_operations_detailed(bytes, J(batch));
        } catch (e) {
          throw refusalOf(e);
        }
      },
    },
  };
}

/** A part of a package, as text (the central directory's entries, stored or deflated). */
function partText(bytes, name) {
  const b = Buffer.from(bytes);
  let end = b.length - 22;
  while (end >= 0 && b.readUInt32LE(end) !== 0x06054b50) end--;
  for (let k = 0, at = b.readUInt32LE(end + 16); k < b.readUInt16LE(end + 10); k++) {
    const nameLen = b.readUInt16LE(at + 28);
    const local = b.readUInt32LE(at + 42);
    const n = b.subarray(at + 46, at + 46 + nameLen).toString("utf8");
    if (n === name) {
      const from = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
      const raw = b.subarray(from, from + b.readUInt32LE(at + 20));
      return (b.readUInt16LE(at + 10) === 8 ? inflateRawSync(raw) : Buffer.from(raw)).toString("utf8");
    }
    at += 46 + nameLen + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32);
  }
  return null;
}

/** A PNG's pixels (8-bit RGB or RGBA, not interlaced): what a screenshot really drew. */
function pngPixels(buf) {
  let at = 8;
  let w = 0;
  let h = 0;
  let ct = 0;
  const idat = [];
  while (at < buf.length) {
    const len = buf.readUInt32BE(at);
    const type = buf.toString("ascii", at + 4, at + 8);
    const data = buf.subarray(at + 8, at + 8 + len);
    if (type === "IHDR") [w, h, ct] = [data.readUInt32BE(0), data.readUInt32BE(4), data[9]];
    else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    at += 12 + len;
  }
  const bpp = ct === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = w * bpp;
  const out = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[y * stride + x - bpp] : 0;
      const b = y > 0 ? out[(y - 1) * stride + x] : 0;
      const c = x >= bpp && y > 0 ? out[(y - 1) * stride + x - bpp] : 0;
      let v = raw[y * (stride + 1) + 1 + x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c;
        const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[y * stride + x] = v & 255;
    }
  }
  return { w, h, rgb: (x, y) => [out[y * stride + x * bpp], out[y * stride + x * bpp + 1], out[y * stride + x * bpp + 2]] };
}

/** The share of pixel columns in a page box that hold a dark pixel (a drawn black edge), from a real screenshot. */
async function darkColumns(app, box) {
  const { data } = await app.send("Page.captureScreenshot", { format: "png", clip: { ...box, scale: 1 } });
  const img = pngPixels(Buffer.from(data, "base64"));
  let dark = 0;
  for (let x = 0; x < img.w; x++) {
    for (let y = 0; y < img.h; y++) {
      const [r, g, b] = img.rgb(x, y);
      if (r < 90 && g < 90 && b < 90) {
        dark++;
        break;
      }
    }
  }
  return img.w ? dark / img.w : 0;
}

const BUDGET = [
  ["Regional budget, Q4", "", "", "", ""],
  ["Region", "Oct", "Nov", "Dec", "Total"],
  ["Gulf", 120, 135, 150, 405],
  ["Levant", 80, 76, 82, 238],
  ["Maghreb", 44, 51, 60, 155],
  ["Europe", 210, 198, 225, 633],
];

/** A two-sheet workbook ("Budget" with a table, an empty "Notes") written by the engine itself. */
function plainBook(glue) {
  let b = glue.create_blank("xlsx");
  const ops = [{ op: "xlsx_rename_sheet", sheet: { index: 0 }, new_name: "Budget" }];
  BUDGET.forEach((row, r) =>
    row.forEach((v, c) => {
      if (v === "") return;
      ops.push({ op: "xlsx_set_cell_value", sheet: { name: "Budget" }, cell: `${String.fromCharCode(65 + c)}${r + 1}`, value: typeof v === "number" ? { type: "number", value: v } : { type: "text", value: v } });
    }),
  );
  ops.push({ op: "xlsx_add_sheet", name: "Notes" });
  b = glue.apply_operations(b, J(ops));
  return Buffer.from(b);
}

/**
 * The same workbook as an owner would style it: the title merged across the table in Arial 16, the header row bold
 * on a fill with a medium bottom rule, thin borders round every cell, the first two rows frozen, the region column
 * 140 px and the title row 32 px: everything the editor reads back from the file.
 */
function styledBook(glue) {
  const name = "Budget";
  const ops = [
    { op: "xlsx_merge_cells", sheet: { name }, range: "A1:E1" },
    ...O.cellStyleOps(name, "A1", { font_family: "Arial", font_size: 16, bold: true }),
    ...O.cellStyleOps(name, "A2:E2", { bold: true, fill_color: "E8EEF7" }),
    ...M.borderOps(name, sel(1, 0, 5, 4), "all"),
    ...M.borderOps(name, sel(1, 0, 1, 4), "bottom", "medium"),
    ...M.freezeOps(name, "freeze-cell", { r: 2, c: 1 }, { rows: 0, cols: 0 }),
    ...M.colWidthOps(name, 0, 140),
    ...M.rowHeightOps(name, 0, 32),
  ];
  return Buffer.from(glue.apply_operations(plainBook(glue), J(ops)));
}

/** The plain workbook with a filter of its own over the table (A2:E6) and B4:B5 merged: rows the filter hides cross it. */
function filteredBook(glue) {
  return zipOf(
    zipEntries(plainBook(glue)).map((e) =>
      e.name === "xl/worksheets/sheet1.xml" ? { name: e.name, data: Buffer.from(e.data.toString("utf8").replace("<pageMargins", '<autoFilter ref="A2:E6"/><mergeCells count="1"><mergeCell ref="B4:B5"/></mergeCells><pageMargins'), "utf8") } : e,
    ),
  );
}

const engineSkip = existsSync(WASM) ? false : "no prebuilt pill-office-wasm in the tree";

describe("Iter 2C · Sheets 1E on the real engine (prebuilt pill-office-wasm)", { skip: engineSkip }, () => {
  const open = async (name) => {
    const { glue, engine: e } = await engine();
    const { session } = await S.OfficeEditSession.open(plainBook(glue), e, new JR.OpJournal({ ...KEY, deliverableId: name }, memoryStorage()));
    const facts = (sheet = "Budget") => session.view.inspection.workbook.sheets.find((s) => s.name === sheet);
    const stage = async (label, ops) => {
      assert.ok(ops.length > 0, `${label}: ops`);
      const r = await session.stage({ label, ops });
      assert.equal(r.ok, true, `${label}: ${r.message}`);
    };
    return { glue, session, facts, stage, bytes: () => session.view.bytes };
  };

  test("Borders: All, Outer, Top, Bottom and None, thin or medium, written to the cells' own borders; one undo step each", async () => {
    const t = await open("borders");
    await t.stage("All borders", M.borderOps("Budget", sel(1, 0, 3, 2), "all"));
    const styles = partText(t.bytes(), "xl/styles.xml");
    assert.match(styles, /<border><left style="thin"\/><right style="thin"\/><top style="thin"\/><bottom style="thin"\/>/, "a thin border on all four edges");
    await t.session.undo();
    assert.doesNotMatch(partText(t.bytes(), "xl/styles.xml"), /style="thin"/, "undone in one");
    await t.stage("Outer borders", M.borderOps("Budget", sel(1, 0, 3, 2), "outer", "medium"));
    const sheet = partText(t.bytes(), "xl/worksheets/sheet1.xml");
    const sOf = (a) => new RegExp(`<c r="${a}"[^>]*\\bs="(\\d+)"`).exec(sheet)?.[1];
    assert.ok(sOf("A2") && sOf("C4") && sOf("B3") === undefined, "the inside cell keeps its own (no style)");
    assert.notEqual(sOf("A2"), sOf("C4"), "the corners take different edges");
    assert.match(partText(t.bytes(), "xl/styles.xml"), /style="medium"/);
    await t.session.undo();
    await t.stage("All borders", M.borderOps("Budget", sel(1, 0, 3, 2), "all"));
    await t.stage("No borders", M.borderOps("Budget", sel(1, 0, 3, 2), "none"));
    const sheetNone = partText(t.bytes(), "xl/worksheets/sheet1.xml");
    const styleNone = partText(t.bytes(), "xl/styles.xml");
    const xfs = [...styleNone.slice(styleNone.indexOf("<cellXfs")).matchAll(/<xf [^>]*borderId="(\d+)"/g)].map((m) => Number(m[1]));
    const bId = (a) => xfs[Number(new RegExp(`<c r="${a}"[^>]*\\bs="(\\d+)"`).exec(sheetNone)?.[1] ?? 0)];
    const borders = [...styleNone.matchAll(/<border\b[^>]*?(?:\/>|>[\s\S]*?<\/border>)/g)].map((m) => m[0]);
    assert.doesNotMatch(borders[bId("B3")] ?? "", /style="(thin|medium|dashed)"/, "None clears every edge");
  });

  test("Merge, Unmerge: read back as the sheet's merged ranges; Unmerge from any cell it covers", async () => {
    const t = await open("merge");
    const plan = M.mergeOps("Budget", sel(0, 0, 0, 4), M.mergesOf(t.facts()));
    assert.equal(plan.unmerge, false);
    await t.stage(plan.label, plan.ops);
    assert.deepEqual(t.facts().merged_ranges, ["A1:E1"]);
    const back = M.mergeOps("Budget", sel(0, 2), M.mergesOf(t.facts()));
    assert.equal(back.unmerge, true, "a cell inside the merge offers Unmerge");
    await t.stage(back.label, back.ops);
    assert.deepEqual(t.facts().merged_ranges, []);
    await t.session.undo();
    assert.deepEqual(t.facts().merged_ranges, ["A1:E1"], "undone in one");
  });

  test("Freeze panes: the top row, the first column, up to a cell, none; read back as the sheet's panes", async () => {
    const t = await open("freeze");
    for (const [choice, active, want] of [
      ["freeze-row", null, { rows: 1, cols: 0 }],
      ["freeze-col", null, { rows: 0, cols: 1 }],
      ["freeze-cell", { r: 2, c: 1 }, { rows: 2, cols: 1 }],
    ]) {
      await t.stage(choice, M.freezeOps("Budget", choice, active, M.freezeOf(t.facts())));
      assert.deepEqual(M.freezeOf(t.facts()), want, choice);
      assert.equal(M.freezeChoiceOf(M.freezeOf(t.facts())), choice);
    }
    await t.stage("Unfreeze", M.freezeOps("Budget", "freeze-none", null, M.freezeOf(t.facts())));
    assert.deepEqual(M.freezeOf(t.facts()), { rows: 0, cols: 0 });
    await t.session.undo();
    assert.deepEqual(M.freezeOf(t.facts()), { rows: 2, cols: 1 }, "undone in one");
  });

  test("Column widths and row heights: a drag's pixels written and read back to the same pixel", async () => {
    const t = await open("sizes");
    for (const px of [48, 100, 137, 240]) {
      await t.stage(`Column C width`, M.colWidthOps("Budget", 2, px));
      assert.equal(M.fileSizes(t.facts(), 64).cols.get(2), px, `column C at ${px}px`);
    }
    for (const px of [18, 32, 61]) {
      await t.stage(`Row 3 height`, M.rowHeightOps("Budget", 2, px));
      assert.equal(M.fileSizes(t.facts(), 64).rows.get(2), px, `row 3 at ${px}px`);
    }
    await t.session.undo();
    assert.equal(M.fileSizes(t.facts(), 64).rows.get(2), 32, "undone in one");
  });

  test("Font family and size: written to the cell's font; Delete sheet never the last one", async () => {
    const t = await open("font");
    await t.stage("Font", O.cellStyleOps("Budget", "B2:E2", { font_family: "Times New Roman" }));
    await t.stage("Font size", O.cellStyleOps("Budget", "B2:E2", { font_size: M.sheetFontPt("14") }));
    const styles = partText(t.bytes(), "xl/styles.xml");
    assert.match(styles, /<font>(?:(?!<\/font>)[\s\S])*<sz val="14"\/>(?:(?!<\/font>)[\s\S])*<name val="Times New Roman"\/>/);
    await t.stage("Delete sheet Notes", M.deleteSheetOps("Notes", 2));
    assert.deepEqual(t.session.view.inspection.workbook.sheets.map((s) => s.name), ["Budget"]);
    assert.deepEqual(M.deleteSheetOps("Budget", 1), [], "the last sheet is never offered");
    await t.session.undo();
    assert.deepEqual(t.session.view.inspection.workbook.sheets.map((s) => s.name), ["Budget", "Notes"], "undone in one");
  });

  test("the styled workbook the pictures open reads back every fact the grid draws", async () => {
    const { glue } = await engine();
    const facts = glue.inspect_document(styledBook(glue)).workbook.sheets[0];
    assert.deepEqual(facts.merged_ranges, ["A1:E1"]);
    assert.deepEqual(facts.freeze_panes, { rows: 2, cols: 1 });
    assert.equal(M.fileSizes(facts, 64).cols.get(0), 140);
    assert.equal(M.fileSizes(facts, 64).rows.get(0), 32);
  });
});

const REPORT = ["Launch review", "Revenue grew on the quarter, led by the Gulf region, while spend stayed inside the plan.", "We ask the board to approve the Maghreb line and to move 2,000 from the Levant to cover it."];

/** A short report written by the engine itself: a title line and two paragraphs (blocks 0 to 2). */
function reportDoc(glue) {
  let b = glue.create_blank("docx");
  b = glue.apply_operations(b, J([{ op: "docx_replace_paragraph_text", block_index: 0, expect_text: "", new_text: REPORT[0] }]));
  for (let i = 1; i < REPORT.length; i++) b = glue.apply_operations(b, J(O.insertParagraphOps(i - 1, REPORT[i])));
  return Buffer.from(b);
}

/** The report as the pictures open it: a 1.5 spaced, indented paragraph with a highlight, a rule and a 3 × 4 table. */
function styledDoc(glue) {
  const ops = [
    ...O.lineSpacingOps(1, 1.5),
    ...O.indentOps(2, 36),
    ...O.runHighlightOps(1, REPORT[1], 0, 13, "yellow"),
    ...O.runFontOps(0, REPORT[0], 0, REPORT[0].length, "Times New Roman"),
    ...O.horizontalRuleOps(0),
  ];
  let b = glue.apply_operations(reportDoc(glue), J(ops));
  b = glue.apply_operations(b, J(O.insertTableOps(3, 3, 4)));
  const t = glue.inspect_document(b).document.tables[0];
  const heads = ["Region", "Oct", "Nov", "Dec"];
  b = glue.apply_operations(b, J(heads.flatMap((h, c) => O.tableCellOps(t.block_index, 0, c, "", h))));
  b = glue.apply_operations(b, J([["Gulf", "120", "135", "150"], ["Levant", "80", "76", "82"]].flatMap((row, r) => row.flatMap((v, c) => O.tableCellOps(t.block_index, r + 1, c, "", v)))));
  return Buffer.from(b);
}

describe("Iter 2C · Docs 1E on the real engine through the edit session", { skip: engineSkip }, () => {
  test("font, highlight, line spacing, indent, a rule, a table and its rows and columns: one undo step each", async () => {
    const { glue, engine: e } = await engine();
    const { session } = await S.OfficeEditSession.open(reportDoc(glue), e, new JR.OpJournal({ ...KEY, deliverableId: "docs" }, memoryStorage()));
    const doc = () => session.view.inspection.document;
    const stage = async (label, ops) => {
      assert.ok(ops.length > 0, `${label}: ops`);
      const r = await session.stage({ label, ops });
      assert.equal(r.ok, true, `${label}: ${r.message}`);
    };
    const own = (i) => D.ownFormat(doc().blocks[i]);
    await stage("Font", O.runFontOps(1, REPORT[1], 0, 7, "Times New Roman"));
    assert.equal(D.ownRunValue(own(1), REPORT[1], 0, 7, "font_family"), "Times New Roman");
    await stage("Highlight", O.runHighlightOps(1, REPORT[1], 0, 7, "yellow"));
    assert.equal(D.ownRunValue(own(1), REPORT[1], 0, 7, "highlight_color"), "yellow");
    await stage("Line spacing", O.lineSpacingOps(2, 2));
    assert.equal(D.lineSpacingShown(null, own(2)), 2);
    await stage("Indent", O.indentOps(2, D.stepIndent(D.indentOf(null, own(2)), 1)));
    assert.equal(D.indentOf(null, own(2)), D.INDENT_STEP_PT);
    await session.undo();
    assert.equal(D.indentOf(null, own(2)), 0, "the indent undone in one");
    await stage("Horizontal line", O.horizontalRuleOps(0));
    assert.equal(D.isRule(doc().blocks[1]), true);
    await stage("Insert table", O.insertTableOps(2, 2, 3));
    const t = () => doc().tables[0];
    assert.deepEqual([t().rows, t().cols], [2, 3]);
    await stage("Insert row below", O.tableRowOps("insert", t().block_index, 2, t().rows));
    await stage("Insert column left", O.tableColOps("insert", t().block_index, 0, t().cols));
    assert.deepEqual([t().rows, t().cols], [3, 4]);
    await stage("Delete row", O.tableRowOps("delete", t().block_index, 0, t().rows));
    await stage("Delete column", O.tableColOps("delete", t().block_index, 3, t().cols));
    assert.deepEqual([t().rows, t().cols], [2, 3]);
    await session.undo();
    assert.deepEqual([t().rows, t().cols], [2, 4], "the column undone in one");
    // A cell of the table is written by its exact text, never by a hash.
    const ops = O.tableCellOps(t().block_index, 0, 1, D.editableCellText(t(), 0, 1), "Oct");
    assert.ok(ops.every((o) => !("expected_hash" in o)) && ops.some((o) => o.op === "docx_set_table_cell_text" && o.expect_text === ""), J(ops));
    await stage("Edit cell", ops);
    assert.equal(D.tableCells(t())[0][1], "Oct");
  });

  test("the Iter 3E contract: a cut cell or one the engine left out is never written; an uncut one by its exact text", () => {
    const t = { block_index: 4, rows: 7, cols: 3, preview: [], cells: [["Region", "Note", "Total"], ["Gulf", "x".repeat(9000), "405"], ["Levant"]], cells_truncated: true, cut_cells: [[1, 1]] };
    assert.deepEqual(D.tableCells(t), t.cells, "the full cells, not the preview");
    assert.equal(D.cellReadOnly(t, 1, 1), true, "cut: its tail past 8,192 characters would be lost");
    assert.equal(D.cellReadOnly(t, 2, 1), true, "absent from a ragged row");
    assert.equal(D.cellReadOnly(t, 5, 0), true, "a row the engine left out");
    assert.equal(D.cellReadOnly(t, 1, 2), false);
    assert.equal(D.editableCellText(t, 1, 1), null);
    assert.equal(D.editableCellText(t, 1, 2), "405");
    const view = D.tableView(t);
    assert.deepEqual(view[2].map((c) => c.text), ["Levant"], "a short row is drawn as long as it is: no empty sliver");
    assert.equal(view[1][1].readOnly, true);
    const src = readFileSync(resolve(OFFICE, "DocumentEditor.tsx"), "utf8");
    assert.doesNotMatch(src, /\bexpected_hash\s*:/, "the document editor never writes a cell by hash");
  });
});

// ------------------------------------------------------------------------------------------------- in the app

const HUB_BIN = resolve(here, "../../../target/release/pill-hub");
const browserSkip = !process.env.CHROME ? "CHROME is not set" : !existsSync(HUB_BIN) ? "no release pill-hub" : !existsSync(WASM) ? "no prebuilt pill-office-wasm" : false;
// Pictures only when asked (Review 1 M8): `ITER2C_SHOTS=<folder>`, or `1` for a folder under the system's tmp (never
// inside the tree).
const SHOTS = !process.env.ITER2C_SHOTS ? null : /^(1|true)$/i.test(process.env.ITER2C_SHOTS) ? join(tmpdir(), "pill-iter2c-shots") : resolve(process.env.ITER2C_SHOTS);

/** The page's helpers over one app: the deliverable opened Expanded, the mouse and keys, menus and the grid's cells. */
function pageKit(app, MAIN) {
  const Q = (s) => J(`${MAIN} ${s}`);
  const until = (expr, ms = 15_000) => app.until(expr, ms);
  const mouse = (type, x, y, extra = {}) => app.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, ...extra });
  const click = async (x, y) => {
    await mouse("mousePressed", x, y);
    await mouse("mouseReleased", x, y);
  };
  const key = (k, code, vk, modifiers = 0) =>
    app.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk, modifiers }).then(() => app.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, modifiers }));
  const center = (s) => app.run(`(() => { const e = document.querySelector(${J(s)}); if (!e) return null; e.scrollIntoView({ inline: "nearest", block: "nearest" }); const r = e.getBoundingClientRect(); return r.width > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height } : null; })()`);
  const menuOpen = `[...document.querySelectorAll('[role=menu]')].some((m) => m.getClientRects().length > 0)`;
  // A menu opened from its trigger: a press, then (a press the page swallowed while it redrew after an edit) a second
  // press, a click and Enter on the focused trigger, each given its moment; what the trigger said if none opens it.
  const openMenu = async (s) => {
    const c = await center(s);
    assert.ok(c, `${s} is on screen`);
    await click(c.x, c.y);
    if (await until(menuOpen, 2_500).then(() => true, () => false)) return;
    const again = await center(s);
    await click(again.x, again.y);
    if (await until(menuOpen, 2_500).then(() => true, () => false)) return;
    await app.run(`(document.querySelector(${J(s)})?.click(), true)`);
    if (await until(menuOpen, 2_500).then(() => true, () => false)) return;
    await app.run(`(document.querySelector(${J(s)})?.focus(), true)`);
    await key("Enter", "Enter", 13);
    if (await until(menuOpen, 4_000).then(() => true, () => false)) return;
    const why = await app.run(`(() => { const e = document.querySelector(${J(s)}); return e ? { disabled: e.disabled ?? null, expanded: e.getAttribute("aria-expanded"), busy: document.querySelector("[aria-busy=true]") ? true : false, active: document.activeElement?.className ?? null } : null; })()`);
    assert.fail(`${s} opened no menu ${J(why)}`);
  };
  const shown = () => app.run(`[...document.querySelectorAll('[role=menu] [role^=menuitem]')].filter((x) => x.getClientRects().length > 0).map((x) => x.textContent.trim())`);
  const chooseItem = (startsWith) =>
    app.run(`(() => { const i = [...document.querySelectorAll('[role=menu] [role^=menuitem]')].find((x) => x.getClientRects().length > 0 && (x.textContent.trim().startsWith(${J(startsWith)}) || x.getAttribute("aria-label") === ${J(startsWith)})); if (!i) return false; i.click(); return true; })()`);
  const closeMenus = async () => {
    await key("Escape", "Escape", 27);
    await until(`!${menuOpen}`).catch(() => undefined);
  };
  return { Q, until, mouse, click, key, center, openMenu, shown, chooseItem, closeMenus, menuOpen };
}

describe("Iter 2C · Sheets 1E in the app", { skip: browserSkip }, () => {
  test("font, size, fill, borders, Merge, Freeze, a column dragged wider and Delete sheet: staged and read back", { timeout: 900_000 }, async (t) => {
    const { openApp } = await import("./browser.mjs");
    const { cmd, registerKept, rows } = await import("./deliverables-seed.mjs");
    const { glue } = await engine();
    const app = await openApp({ width: 1440, height: 900, signal: t.signal });
    try {
      const project = rows(app.hub, "project")[0]?.id ?? null;
      const title = `Sheets 1E ${Date.now().toString(36)}`;
      cmd(app.hub, "thread.create", { project, title, harness: "claude-code" });
      const thread = rows(app.hub, "thread").find((t) => t.title === title)?.id;
      const id = registerKept(app.hub, { project, thread, name: "Regional Budget.xlsx", mime: XLSX, bytes: plainBook(glue) });
      const MAIN = "section.dlv:not([data-placement=inline])";
      const k = pageKit(app, MAIN);
      const { Q, until, mouse, click, key, center, openMenu, chooseItem, closeMenus } = k;
      const td = (r, c) => `${MAIN} td[data-cell="${r}:${c}"]`;
      const tool = (label) => `${MAIN} .dlv-sheet-tools [aria-label=${J(label)}]`;
      const cellCss = (r, c, prop) => app.run(`(() => { const e = document.querySelector(${J(td(r, c))}); return e ? getComputedStyle(e)[${J(prop)}] : null; })()`);
      const open = async () => {
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "deliverable", id: ${J(id)} } })`);
        await until(`!!document.querySelector(${J(td(2, 0))}) && (document.querySelector(${J(td(2, 0))}).textContent ?? "").includes("Gulf")`, 30_000);
        await until(`!!document.querySelector(${Q(".dlv-sheet-tools")})`);
        await sleep(300);
      };
      const pickCell = async (r, c) => {
        const p = await center(td(r, c));
        await click(p.x, p.y);
        await until(`document.querySelector(${J(td(r, c))})?.getAttribute("aria-selected") === "true"`);
      };
      const pickRange = async (r0, c0, r1, c1) => {
        const a = await center(td(r0, c0));
        const b = await center(td(r1, c1));
        await mouse("mousePressed", a.x, a.y);
        for (let i = 1; i <= 4; i++) await mouse("mouseMoved", a.x + ((b.x - a.x) * i) / 4, a.y + ((b.y - a.y) * i) / 4);
        await mouse("mouseReleased", b.x, b.y);
        await until(`document.querySelector(${J(td(r1, c1))})?.getAttribute("aria-selected") === "true"`);
      };
      const undo = async (r, c) => {
        await app.run(`(document.querySelector(${J(td(r, c))})?.focus(), true)`);
        await key("z", "KeyZ", 90, 2);
      };

      await open();
      assert.equal(await app.run(`!!document.querySelector(".dlv-live")`), false, "no SteerBar thread line (a15b3729d7)");
      // Review 1 P2-5: a finger's tap on a column's edge (a pixel of jitter) writes nothing: Undo stays off.
      const undoOff = () => app.run(`document.querySelector(${Q('[aria-label="Undo"]')})?.disabled ?? null`);
      assert.equal(await undoOff(), true, "nothing staged on opening");
      {
        const e = await app.run(`(() => { const r = document.querySelector(${Q('thead th[data-col="3"] .dlv-col-rs')}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
        await mouse("mousePressed", e.x, e.y);
        await mouse("mouseMoved", e.x + 1, e.y);
        await mouse("mouseReleased", e.x + 1, e.y);
        await sleep(900);
        assert.equal(await undoOff(), true, "a tap's jitter on an edge writes no size");
      }
      // The font in force, read back: the workbook's default with no font of its own (the blank's Calibri, 11).
      await pickCell(2, 0);
      assert.deepEqual(await app.run(`({ f: document.querySelector(${Q(".dlv-sheet-font-w")})?.textContent.trim(), s: document.querySelector(${Q(".dlv-sheet-size-w")})?.textContent.trim() })`), { f: "Calibri", s: "11" });

      // Font family and size from the toolbar: drawn in the grid and read back on the toolbar.
      await openMenu(`${MAIN} .dlv-sheet-font`);
      assert.deepEqual(await k.shown(), ["Aptos", "Aptos Display", "Arial", "Calibri", "Cambria", "Courier New", "Times New Roman"]);
      assert.ok(await chooseItem("Arial"));
      await until(`document.querySelector(${Q(".dlv-sheet-font-w")})?.textContent.trim() === "Arial"`);
      assert.match(await cellCss(2, 0, "fontFamily"), /Arial/);
      await openMenu(`${MAIN} .dlv-sheet-size`);
      assert.ok(await chooseItem("18"));
      await until(`document.querySelector(${Q(".dlv-sheet-size-w")})?.textContent.trim() === "18"`);
      assert.equal(await cellCss(2, 0, "fontSize"), "24px", "18pt drawn");
      console.log(`# font read back: Arial 18 on A3`);

      // Fill (the projection's \`background\`): drawn and shown on the fill tool's bar.
      await app.run(`(() => { const i = document.querySelector(${Q('input[aria-label="Fill colour"]')}); i.value = "#ffd966"; i.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
      await until(`getComputedStyle(document.querySelector(${J(td(2, 0))})).backgroundColor === "rgb(255, 217, 102)"`);
      await until(`document.querySelector(${Q('input[aria-label="Fill colour"]')})?.value === "#ffd966"`);
      console.log(`# fill read back: #ffd966 in the cell and on the tool`);

      // Borders: All on B3:C4, drawn on the cells' own edges; the tool reads them back.
      await pickRange(2, 1, 3, 2);
      await openMenu(tool("Borders"));
      assert.deepEqual(await k.shown(), ["All borders", "Outer borders", "Top border", "Bottom border", "No borders", "Thin", "Medium"]);
      assert.ok(await chooseItem("All borders"));
      const edge = (r, c, side) => `getComputedStyle(document.querySelector(${J(td(r, c))}), "::before").border${side}`;
      await until(`${edge(2, 1, "TopColor")} === "rgb(0, 0, 0)" && ${edge(2, 1, "LeftStyle")} === "solid" && ${edge(3, 2, "RightColor")} === "rgb(0, 0, 0)" && ${edge(3, 2, "BottomWidth")} === "1px"`);
      await until(`document.querySelector(${Q(".dlv-sheet-borders")})?.hasAttribute("data-on")`);
      // Review 1 P1-1: the edges are really drawn (pixels, not computed styles) on a bordered cell that is not the active
      // one, and an unbordered cell's edge stays the gridline's.
      await pickCell(7, 4);
      await sleep(300);
      const band = (r, c) => app.run(`(() => { const q = document.querySelector(${J(td(r, c))}).getBoundingClientRect(); return { x: q.left + 4, y: q.top - 2, width: q.width - 8, height: 5 }; })()`);
      const drawn = await darkColumns(app, await band(2, 1));
      const control = await darkColumns(app, await band(8, 4));
      assert.ok(drawn >= 0.8, `B3's top edge drawn black across ${Math.round(drawn * 100)}% of it`);
      assert.ok(control <= 0.05, `an unbordered cell's edge has no black (${Math.round(control * 100)}%)`);
      console.log(`# borders read back: B3:C4 all edges black · B3 top edge pixels ${Math.round(drawn * 100)}% dark, control ${Math.round(control * 100)}%`);

      // Merge B3:C4: one cell spanning two rows and two columns; the tool pressed, worded Unmerge; Unmerge from it.
      await pickRange(2, 1, 3, 2);
      await app.run(`(document.querySelector(${J(tool("Merge cells"))}).click(), true)`);
      await until(`document.querySelector(${J(td(2, 1))})?.rowSpan === 2 && document.querySelector(${J(td(2, 1))})?.colSpan === 2 && !document.querySelector(${J(td(3, 2))})`);
      await until(`document.querySelector(${Q(".dlv-sheet-merge")})?.getAttribute("aria-pressed") === "true"`);
      assert.equal(await app.run(`document.querySelector(${Q(".dlv-sheet-merge")}).getAttribute("aria-label")`), "Unmerge cells");
      await pickCell(2, 1);
      assert.equal(await app.run(`document.querySelector(${J(td(3, 2))})?.getAttribute("aria-selected") ?? "covered"`), "covered");
      // Review 1 P2-2: keys step over the merge and land on it as a whole, the focus always on a drawn cell.
      const at = () => app.run(`({ focus: document.activeElement?.dataset?.cell ?? null, tab0: document.querySelector(${Q('td[tabindex="0"]')})?.dataset.cell ?? null })`);
      await pickCell(2, 0);
      await key("ArrowRight", "ArrowRight", 39);
      await until(`document.activeElement?.dataset?.cell === "2:1"`);
      await key("ArrowRight", "ArrowRight", 39);
      await until(`document.activeElement?.dataset?.cell === "2:3"`);
      await key("ArrowLeft", "ArrowLeft", 37);
      await until(`document.activeElement?.dataset?.cell === "2:1"`);
      await key("ArrowDown", "ArrowDown", 40);
      await until(`document.activeElement?.dataset?.cell === "4:1"`);
      assert.deepEqual(await at(), { focus: "4:1", tab0: "4:1" }, "Down leaves the merge from its last row");
      await pickCell(2, 1);
      await app.run(`(document.querySelector(${J(tool("Unmerge cells"))}).click(), true)`);
      await until(`!!document.querySelector(${J(td(3, 2))}) && document.querySelector(${J(td(2, 1))}).colSpan === 1`);
      console.log(`# merge read back: B3:C4 spans 2×2, then unmerged`);

      // View › Freeze › 1 row (the menu bar): the first row sticks under the heads as the grid scrolls.
      await pickCell(4, 1);
      const menuT = await app.run(`(() => { const b = [...document.querySelectorAll(${Q(".dlv-sheet-menubar .dlv-mb-t")})].find((x) => x.textContent.trim() === "View"); if (!b) return false; b.setAttribute("data-t", "View"); return true; })()`);
      assert.ok(menuT, "the desktop's menu bar");
      await openMenu(`${MAIN} .dlv-mb-t[data-t="View"]`);
      assert.ok(await chooseItem("1 row"));
      await until(`[...document.querySelectorAll(${Q(".dlv-grid-wrap style")})].some((s) => s.textContent.includes("position:sticky;top:"))`);
      const stuck = await app.run(`(async () => { const w = document.querySelector(${Q(".dlv-grid-wrap")}); w.scrollTop = 0; await new Promise((r) => requestAnimationFrame(r)); const at0 = document.querySelector(${J(td(0, 1))}).getBoundingClientRect().top; w.scrollTop = 400; await new Promise((r) => setTimeout(r, 120)); const at1 = document.querySelector(${J(td(0, 1))}).getBoundingClientRect().top; const head = document.querySelector(${Q('thead th[data-col="1"]')}).getBoundingClientRect().bottom; w.scrollTop = 0; return { at0, at1, head, scrolled: w.scrollHeight > w.clientHeight }; })()`);
      if (stuck.scrolled) assert.ok(Math.abs(stuck.at1 - stuck.head) <= 2, `the frozen row stays under the heads (${J(stuck)})`);
      console.log(`# freeze read back: row 1 sticky ${J(stuck)}`);
      await undo(4, 1);
      await until(`![...document.querySelectorAll(${Q(".dlv-grid-wrap style")})].some((s) => s.textContent.includes("position:sticky;top:"))`);

      // Column C dragged 60 px wider: written to the file (it stays after the redraw), and Undo puts it back.
      const th = `${MAIN} thead th[data-col="2"]`;
      const w0 = await app.run(`document.querySelector(${J(th)}).getBoundingClientRect().width`);
      const rs = await app.run(`(() => { const r = document.querySelector(${J(th + " .dlv-col-rs")}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      await mouse("mousePressed", rs.x, rs.y);
      for (let i = 1; i <= 6; i++) await mouse("mouseMoved", rs.x + i * 10, rs.y);
      await mouse("mouseReleased", rs.x + 60, rs.y);
      await sleep(1200);
      const w1 = await app.run(`document.querySelector(${J(th)}).getBoundingClientRect().width`);
      assert.ok(Math.abs(w1 - (w0 + 60)) <= 2, `column C ${w0} → ${w1}`);
      await undo(4, 1);
      await until(`Math.abs(document.querySelector(${J(th)}).getBoundingClientRect().width - ${w0}) <= 2`);
      console.log(`# column C: ${w0}px → ${w1}px written, undone`);

      // Delete sheet from the tab's menu: Budget (in view, a cell picked and a Find run on it) goes; Notes takes its
      // place and its index with none of Budget's own state (Review 1 P2-4); with one sheet left Delete is off.
      const tabs = () => app.run(`[...document.querySelectorAll(${Q(".dlv-tabs .dlv-tab[role=tab]")})].map((t) => t.textContent.trim())`);
      assert.deepEqual(await tabs(), ["Budget", "Notes"]);
      await pickCell(3, 0);
      await app.run(`(() => { const i = document.querySelector(${Q('input[aria-label="Find in sheet"]')}); i.focus(); i.value = "Gulf"; i.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
      await key("Enter", "Enter", 13);
      await until(`!!document.querySelector(${Q(".dlv-sheet-find .dlv-readout")})`);
      await openMenu(`${MAIN} .dlv-tab-more`);
      assert.ok(await chooseItem("Delete"));
      await until(`document.querySelectorAll(${Q(".dlv-tabs .dlv-tab[role=tab]")}).length === 1`);
      await until(`document.querySelector(${Q('.dlv-tabs .dlv-tab[aria-selected="true"]')})?.textContent.trim() === "Notes"`);
      await sleep(400);
      assert.deepEqual(
        await app.run(`({ picked: document.querySelectorAll(${Q('td[aria-selected="true"]')}).length, find: !!document.querySelector(${Q(".dlv-sheet-find .dlv-readout")}) })`),
        { picked: 0, find: false },
        "the deleted sheet's selection and Find went with it",
      );
      await openMenu(`${MAIN} .dlv-tab-more`);
      assert.equal(await app.run(`[...document.querySelectorAll('[role=menu] [role^=menuitem]')].find((x) => x.getClientRects().length > 0 && x.textContent.trim() === "Delete")?.getAttribute("aria-disabled")`), "true", "the last sheet is never deleted");
      await closeMenus();
      console.log(`# delete sheet: Budget gone (its selection and Find with it), Delete off on the last`);

      // Review 1 P2-1: a filter hiding rows a merge crosses never shifts a row's cells into another column.
      const fid = registerKept(app.hub, { project, thread, name: "Filtered Budget.xlsx", mime: XLSX, bytes: filteredBook(glue) });
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "deliverable", id: ${J(fid)} } })`);
      await until(`(document.querySelector(${J(td(2, 0))})?.textContent ?? "").includes("Gulf") && document.querySelector(${J(td(3, 1))})?.rowSpan === 2`, 30_000);
      await until(`!!document.querySelector(${Q('[aria-label="Filter column A"]')})`, 15_000);
      const aligned = () =>
        app.run(`(() => { const bad = []; for (const c of document.querySelectorAll(${Q("tbody td[data-cell]")})) { const [r, k] = c.dataset.cell.split(":").map(Number); const h = document.querySelector(${Q("thead th[data-col]")}.replace("[data-col]", '[data-col="' + k + '"]')); if (h && Math.abs(c.getBoundingClientRect().left - h.getBoundingClientRect().left) > 1.5) bad.push(c.dataset.cell); } return bad.slice(0, 6); })()`);
      for (const hide of ["Maghreb", "Levant"]) {
        // The filter list is a popover (not a menu): one press on the head's filter button, then its values.
        const fb = await center(`${MAIN} [aria-label="Filter column A"]`);
        await click(fb.x, fb.y);
        await until(`[...document.querySelectorAll(".dlv-filter-pop .dlv-filter-item")].some((l) => l.getClientRects().length > 0 && l.textContent.includes(${J(hide)}))`);
        await app.run(`(() => { const items = [...document.querySelectorAll(".dlv-filter-pop .dlv-filter-item")]; for (const l of items) { const i = l.querySelector("input[type=checkbox]"); const want = !l.textContent.includes(${J(hide)}); if (i.checked !== want) i.click(); } return true; })()`);
        await app.run(`([...document.querySelectorAll(".dlv-filter-pop .dlv-btn.is-primary")].find((b) => b.textContent.trim() === "Apply")?.click(), true)`);
        await until(`![...document.querySelectorAll(${Q("tbody td[data-cell]")})].some((c) => c.textContent.includes(${J(hide)}))`);
        await sleep(300);
        assert.deepEqual(await aligned(), [], `every drawn cell under its own column with ${hide} hidden`);
        const span = await app.run(`document.querySelector(${J(td(3, 1))})?.rowSpan ?? null`);
        assert.equal(span, hide === "Maghreb" ? 1 : null, `B4:B5 with ${hide} hidden: ${hide === "Maghreb" ? "spans the one row drawn" : "its top-left row hidden, drawn as its own cells"}`);
        await app.run(`([...document.querySelectorAll(${Q(".dlv-sheet-filtered .dlv-filter-clear")})][0]?.click(), true)`);
        await until(`document.querySelector(${J(td(3, 1))})?.rowSpan === 2`);
      }
      console.log(`# filter + merge: B4:B5 with Maghreb or Levant hidden, every cell under its own column`);

      // The page never scrolls sideways on the desktop with every new tool drawn.
      assert.equal(await app.run(`document.documentElement.scrollWidth <= innerWidth + 1`), true);

      if (SHOTS) await sheetShots(app, { glue, cmd, registerKept, project, thread, MAIN, k });
    } finally {
      await app.close();
    }
  });
});

describe("Iter 2C · Docs 1E in the app", { skip: browserSkip }, () => {
  test("font, highlight, line spacing, indent, a rule, Insert table and its row and column tools: staged and read back", { timeout: 900_000 }, async (t) => {
    const { openApp } = await import("./browser.mjs");
    const { cmd, registerKept, rows } = await import("./deliverables-seed.mjs");
    const { glue } = await engine();
    const app = await openApp({ width: 1440, height: 900, signal: t.signal });
    try {
      const project = rows(app.hub, "project")[0]?.id ?? null;
      const title = `Docs 1E ${Date.now().toString(36)}`;
      cmd(app.hub, "thread.create", { project, title, harness: "claude-code" });
      const thread = rows(app.hub, "thread").find((t) => t.title === title)?.id;
      const id = registerKept(app.hub, { project, thread, name: "Launch Review.docx", mime: DOCX, bytes: reportDoc(glue) });
      const MAIN = "section.dlv:not([data-placement=inline])";
      const k = pageKit(app, MAIN);
      const { Q, until, click, center, openMenu, chooseItem } = k;
      const para = (i) => `${MAIN} [data-block="${i}"]`;
      const tool = (label) => `${MAIN} .dlv-office-tools [aria-label=${J(label)}]`;
      const css = (s, prop) => app.run(`(() => { const e = document.querySelector(${J(s)}); return e ? getComputedStyle(e)[${J(prop)}] : null; })()`);
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "deliverable", id: ${J(id)} } })`);
      await until(`(document.querySelector(${J(para(2))})?.textContent ?? "").includes("Maghreb")`, 30_000);
      await sleep(400);
      assert.equal(await app.run(`!!document.querySelector(".dlv-live")`), false, "no SteerBar thread line (a15b3729d7)");
      // A paragraph made current (its caret in it): a press on its words, or on it while it is open for typing.
      const current = async (i) => {
        if (await app.run(`!!document.querySelector(${J(para(i))})?.classList.contains("is-current")`)) return;
        const p = (await center(`${para(i)} [data-text]`)) ?? (await center(para(i)));
        await click(p.x, p.y);
        await until(`document.querySelector(${J(para(i))})?.classList.contains("is-current")`);
      };

      // Line spacing: Double on paragraph 2, drawn and checked in its menu.
      await current(2);
      const lh0 = await css(para(2), "lineHeight");
      await openMenu(tool("Line spacing"));
      assert.ok(await chooseItem("Double"));
      await until(`getComputedStyle(document.querySelector(${J(para(2))})).lineHeight !== ${J(lh0)}`);
      await openMenu(tool("Line spacing"));
      assert.equal(await app.run(`[...document.querySelectorAll('[role=menu] [role=menuitemradio]')].find((x) => x.getClientRects().length > 0 && x.getAttribute("aria-checked") === "true")?.textContent.trim()`), "Double");
      await k.closeMenus();
      console.log(`# line spacing read back: ${lh0} → ${await css(para(2), "lineHeight")}`);

      // Increase indent, read back as the paragraph's own; Decrease takes it back to the margin.
      await current(2);
      const m0 = parseFloat(await css(para(2), "marginInlineStart"));
      await app.run(`(document.querySelector(${J(tool("Increase indent"))}).click(), true)`);
      await until(`Math.abs(parseFloat(getComputedStyle(document.querySelector(${J(para(2))})).marginInlineStart) - ${m0 + 48}) < 0.5`);
      await current(2);
      await app.run(`(document.querySelector(${J(tool("Decrease indent"))}).click(), true)`);
      await until(`Math.abs(parseFloat(getComputedStyle(document.querySelector(${J(para(2))})).marginInlineStart) - ${m0}) < 0.5`);
      console.log(`# indent read back: 36pt then 0`);

      // Font and highlight on the word at the caret (Word's own rule: a caret formats the word it is in), drawn on its
      // run; with the caret back in the word, the toolbar reads the font back.
      // The caret inside "Revenue" (between its third and fourth letters), never on a word's edge: measured on the
      // drawn words, or (the paragraph open for typing) placed in its box.
      const caretIn = async (i) => {
        const at = await app.run(`(() => { const box = document.querySelector(${J(para(i) + " textarea")}); if (box) { box.focus(); box.setSelectionRange(3, 3); box.dispatchEvent(new MouseEvent("mouseup", { bubbles: true })); box.dispatchEvent(new Event("select", { bubbles: true })); return null; } const root = document.querySelector(${J(para(i) + " [data-text]")}); const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { const k = n.textContent.indexOf("Revenue"); if (k >= 0) { const r = document.createRange(); r.setStart(n, k + 3); r.setEnd(n, k + 4); const q = r.getBoundingClientRect(); return { x: q.left + 0.5, y: q.top + q.height / 2 }; } } return null; })()`);
        if (at) await click(at.x, at.y);
        await sleep(250);
      };
      const docState = () => app.run(`(() => { const box = document.querySelector(${J(para(1) + " textarea")}); return { word: document.querySelector(${Q(".dlv-docs-font-word")})?.textContent.trim(), editing: !!box, caret: box ? [box.selectionStart, box.selectionEnd] : null, current: [...document.querySelectorAll(${Q(".dlv-para.is-current")})].map((e) => e.dataset.block), runs: [...document.querySelectorAll(${J(para(1) + " [data-text] *")})].filter((e) => e.children.length === 0).slice(0, 3).map((e) => [e.textContent.slice(0, 12), getComputedStyle(e).fontFamily.slice(0, 40)]) }; })()`);
      const runStyled = (test) => `[...document.querySelectorAll(${J(para(1) + " *")})].some((e) => e.textContent.trim().startsWith("Revenue") && e.children.length === 0 && (${test})(getComputedStyle(e)))`;
      await current(1);
      await caretIn(1);
      await openMenu(`${MAIN} .dlv-docs-font`);
      // Review 1 P1-2: a family outside the page's own inherited stack (Georgia, Times New Roman), drawn on the word's
      // own span: its inline style and what the browser computes.
      assert.ok(await chooseItem("Courier New"));
      // A caret-word format reopens the paragraph's box at the caret: the caret goes to the next paragraph, so this one
      // is drawn as its runs again.
      await until(`!!document.querySelector(${Q(".dlv-docs-font-word")}) && !document.querySelector(${Q('[aria-busy="true"]')})`).catch(() => undefined);
      await sleep(300);
      {
        const p2 = (await center(`${para(2)} [data-text]`)) ?? (await center(para(2)));
        await click(p2.x, p2.y);
        await until(`!document.querySelector(${J(para(1) + " textarea")}) && !!document.querySelector(${J(para(1) + " [data-text]")})`);
      }
      await until(`[...document.querySelectorAll(${J(para(1) + " [data-text] *")})].some((e) => e.children.length === 0 && e.textContent.trim().startsWith("Revenue") && /Courier New/.test(e.style.fontFamily) && /Courier New/.test(getComputedStyle(e).fontFamily))`);
      await caretIn(1);
      try {
        await until(`document.querySelector(${Q(".dlv-docs-font-word")})?.textContent.trim() === "Courier New"`);
      } catch (e) {
        console.log(`# font readout state ${J(await docState())}`);
        throw e;
      }
      // The highlight on "Revenue" selected on the page (the box closed first): the selection is what a tool formats.
      await k.key("Escape", "Escape", 27);
      await until(`!document.querySelector(${J(para(1) + " textarea")})`).catch(() => undefined);
      const picked = await app.run(`(() => { const root = document.querySelector(${J(para(1) + " [data-text]")}); if (!root) return false; const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { const k = n.textContent.indexOf("Revenue"); if (k >= 0) { const r = document.createRange(); r.setStart(n, k); r.setEnd(n, k + 7); const s = getSelection(); s.removeAllRanges(); s.addRange(r); n.parentElement.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 })); return true; } } return false; })()`);
      assert.ok(picked, "Revenue selected on the page");
      await openMenu(tool("Highlight colour"));
      assert.ok(await chooseItem("Yellow"));
      await until(runStyled(`(c) => c.backgroundColor !== "rgba(0, 0, 0, 0)"`));
      console.log(`# font (Courier New, inline and computed) and highlight read back on "Revenue"`);

      // Insert › Horizontal line after the title.
      await current(0);
      await app.run(`(document.querySelector(${J(tool("Horizontal line"))}).click(), true)`);
      await until(`!!document.querySelector(${Q(".dlv-para.is-rule")})`);

      // Insert table: 3 × 4 from the grid picker, then its row and column tools on a picked cell.
      await current(2);
      await openMenu(tool("Insert table"));
      await app.run(`(document.querySelector('.dlv-docs-tcell[aria-label="Table 3 × 4"]').click(), true)`);
      const shape = () => app.run(`(() => { const t = document.querySelector(${Q(".dlv-doc-table")}); return t ? [t.rows.length, Math.max(...[...t.rows].map((r) => r.cells.length))] : null; })()`);
      await until(`!!document.querySelector(${Q(".dlv-doc-table")})`);
      assert.deepEqual(await shape(), [3, 4]);
      const cell = await center(`${MAIN} .dlv-doc-table tr:nth-child(2) td:nth-child(2)`);
      await click(cell.x, cell.y);
      await until(`!!document.querySelector(${Q('.dlv-docs-tabletools button[data-table-tool="row-below"]')})`);
      await app.run(`(document.querySelector(${Q('.dlv-docs-tabletools button[data-table-tool="row-below"]')}).click(), true)`);
      await until(`document.querySelector(${Q(".dlv-doc-table")})?.rows.length === 4`);
      await click(cell.x, cell.y);
      await until(`!!document.querySelector(${Q('.dlv-docs-tabletools button[data-table-tool="col-delete"]')})`);
      await app.run(`(document.querySelector(${Q('.dlv-docs-tabletools button[data-table-tool="col-delete"]')}).click(), true)`);
      await until(`Math.max(...[...document.querySelector(${Q(".dlv-doc-table")}).rows].map((r) => r.cells.length)) === 3`);
      console.log(`# table: 3×4 inserted, a row below, a column deleted → ${J(await shape())}`);
      assert.equal(await app.run(`document.documentElement.scrollWidth <= innerWidth + 1`), true);

      if (SHOTS) await docShots(app, { glue, registerKept, project, thread, MAIN, k });
    } finally {
      await app.close();
    }
  });
});

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "ipad-landscape", width: 1194, height: 834, touch: true, mobile: false },
  { name: "ipad-portrait", width: 834, height: 1194, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
];

/** A picture and its facts: the page never wider than the screen, no coarse target under 44 px, no menu clipped. */
async function snapper(app, manifest, scope) {
  return async (name, extra = {}) => {
    await sleep(450);
    const { data } = await app.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(data, "base64"));
    const facts = await app
      .run(
        `(() => { const coarse = matchMedia("(pointer: coarse)").matches; const small = coarse ? [...document.querySelectorAll(${J(`${scope} :is(button,[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox],label.dlv-tool,[role=tab])`)})].filter((e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden").filter((e) => { const r = e.getBoundingClientRect(); return r.right > 0 && r.left < innerWidth && (r.height < 43.5 || r.width < 43.5); }).map((e) => e.getAttribute("aria-label") ?? e.textContent.trim()).slice(0, 8) : []; const clipped = [...document.querySelectorAll('[role=menu]')].filter((m) => m.getClientRects().length > 0).filter((m) => { const r = m.getBoundingClientRect(); return r.left < -0.5 || r.right > innerWidth + 0.5 || r.top < -0.5 || r.bottom > innerHeight + 0.5; }).length; return { overflowX: document.documentElement.scrollWidth > innerWidth + 1, coarse, small, clipped, live: !!document.querySelector(".dlv-live") }; })()`,
      )
      .catch(() => null);
    manifest.push({ name, ...facts, ...extra });
  };
}

async function eachDevice(app, until, fn) {
  for (const device of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 2, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const theme of ["dark", "light"]) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(theme)}), true)`);
      await app.send("Page.reload", { ignoreCache: false });
      await sleep(500);
      await until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
      await fn(device, theme);
    }
  }
  await app.send("Emulation.setTouchEmulationEnabled", { enabled: false });
  await app.send("Emulation.clearDeviceMetricsOverride");
}

/**
 * The workbook's pictures: a styled budget (merged title in Arial 16, the header bold on a fill with a medium rule,
 * borders, two frozen rows and a frozen column, a wide first column) read back from the file, with the header cell
 * picked (its font on the toolbar), the Borders menu, the Font menu and, on a finger, View › Freeze in the folded Menus.
 */
async function sheetShots(app, { glue, cmd, registerKept, project, thread, MAIN, k }) {
  mkdirSync(SHOTS, { recursive: true });
  const id = registerKept(app.hub, { project, thread, name: "Regional Budget (styled).xlsx", mime: XLSX, bytes: styledBook(glue) });
  const manifest = [];
  const snap = await snapper(app, manifest, MAIN);
  const td = (r, c) => `${MAIN} td[data-cell="${r}:${c}"]`;
  await eachDevice(app, k.until, async (device, theme) => {
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "deliverable", id: ${J(id)} } })`);
    await k.until(`(document.querySelector(${J(td(2, 0))})?.textContent ?? "").includes("Gulf")`, 30_000);
    await sleep(400);
    const base = `sheets-2c-${device.name}-${theme}`;
    const p = await k.center(td(1, 1));
    await k.click(p.x, p.y);
    await k.until(`document.querySelector(${J(td(1, 1))})?.getAttribute("aria-selected") === "true"`);
    const look = await app.run(`({ font: document.querySelector(${k.Q(".dlv-sheet-font-w")})?.textContent.trim(), merged: document.querySelector(${J(td(0, 0))})?.colSpan, sticky: [...document.querySelectorAll(${k.Q(".dlv-grid-wrap style")})].some((s) => s.textContent.includes("position:sticky;top:")) })`);
    await snap(`${base}-styled`, look);
    if (device.touch) await app.run(`(document.querySelector(${k.Q(".dlv-sheet-borders")})?.scrollIntoView({ inline: "center", block: "nearest" }), true)`);
    await k.openMenu(`${MAIN} .dlv-sheet-borders`);
    await snap(`${base}-borders`);
    await k.closeMenus();
    if (device.touch) await app.run(`(document.querySelector(${k.Q(".dlv-sheet-font")})?.scrollIntoView({ inline: "center", block: "nearest" }), true)`);
    await k.openMenu(`${MAIN} .dlv-sheet-font`);
    await snap(`${base}-font`);
    await k.closeMenus();
    if (device.touch) {
      await app.run(`(document.querySelector(${k.Q(".dlv-sheet-tools")}).scrollLeft = 0, true)`);
      await k.openMenu(`${MAIN} .dlv-mb-compact`);
      assert.ok(await k.chooseItem("View"));
      await k.until(`[...document.querySelectorAll('.dlv-mb-drill [role^=menuitem]')].some((x) => x.textContent.trim() === "Up to active cell")`);
      await snap(`${base}-freeze-menu`);
      await k.closeMenus();
    }
  });
  writeFileSync(join(SHOTS, "sheets-manifest.json"), JSON.stringify(manifest, null, 2));
  const bad = manifest.filter((m) => m.overflowX || m.clipped > 0);
  assert.deepEqual(bad.map((m) => m.name), [], "no picture scrolls sideways or clips a menu");
  // The owner's Round 1 sign-off (a15b3729d7 folded in): the SteerBar's thread line is gone from every picture.
  assert.deepEqual(manifest.filter((m) => m.live).map((m) => m.name), [], "no SteerBar thread line (.dlv-live)");
}

/**
 * The document's pictures: a report with a rule, a 1.5 spaced highlighted paragraph, an indented one and a table, read
 * back from the file; a table cell picked (its row and column tools), the table picker and the highlight swatches.
 */
async function docShots(app, { glue, registerKept, project, thread, MAIN, k }) {
  mkdirSync(SHOTS, { recursive: true });
  const id = registerKept(app.hub, { project, thread, name: "Launch Review (styled).docx", mime: DOCX, bytes: styledDoc(glue) });
  // An existing document no 1E op has touched (Review 1 M9): its paragraphs' own spacing as Flow now draws it.
  const plain = registerKept(app.hub, { project, thread, name: "Launch Review (as written).docx", mime: DOCX, bytes: reportDoc(glue) });
  const manifest = [];
  const snap = await snapper(app, manifest, MAIN);
  await eachDevice(app, k.until, async (device, theme) => {
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "deliverable", id: ${J(id)} } })`);
    await k.until(`!!document.querySelector(${k.Q(".dlv-doc-table")})`, 30_000);
    await sleep(400);
    const base = `docs-2c-${device.name}-${theme}`;
    const c = await k.center(`${MAIN} .dlv-doc-table tr:nth-child(2) td:nth-child(2)`);
    await k.click(c.x, c.y);
    await k.until(`!!document.querySelector(${k.Q(".dlv-docs-tabletools button")})`).catch(() => undefined);
    const look = await app.run(`({ rule: !!document.querySelector(${k.Q(".dlv-para.is-rule")}), tools: !!document.querySelector(${k.Q(".dlv-docs-tabletools button")}) })`);
    await snap(`${base}-table-picked`, look);
    const p = (await k.center(`${MAIN} [data-block="2"] [data-text]`)) ?? (await k.center(`${MAIN} [data-block="2"]`));
    await k.click(p.x, p.y);
    await sleep(200);
    if (device.touch) await app.run(`(document.querySelector(${k.Q(".dlv-docs-tabletool")})?.scrollIntoView({ inline: "center", block: "nearest" }), true)`);
    await k.openMenu(`${MAIN} .dlv-docs-tabletool`);
    await snap(`${base}-table-picker`);
    await k.closeMenus();
    if (device.touch) await app.run(`(document.querySelector(${k.Q(".dlv-docs-highlight")})?.scrollIntoView({ inline: "center", block: "nearest" }), true)`);
    await k.openMenu(`${MAIN} .dlv-docs-highlight`);
    await snap(`${base}-highlight`);
    await k.closeMenus();
    if (device.name === "desktop" || device.name === "phone") {
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "deliverable", id: ${J(plain)} } })`);
      await k.until(`(document.querySelector(${J(`${MAIN} [data-block="2"]`)})?.textContent ?? "").includes("Maghreb")`, 30_000);
      await sleep(400);
      await snap(`${base}-existing`);
    }
  });
  writeFileSync(join(SHOTS, "docs-manifest.json"), JSON.stringify(manifest, null, 2));
  const bad = manifest.filter((m) => m.overflowX || m.clipped > 0);
  assert.deepEqual(bad.map((m) => m.name), [], "no picture scrolls sideways or clips a menu");
  // The owner's Round 1 sign-off (a15b3729d7 folded in): the SteerBar's thread line is gone from every picture.
  assert.deepEqual(manifest.filter((m) => m.live).map((m) => m.name), [], "no SteerBar thread line (.dlv-live)");
}
