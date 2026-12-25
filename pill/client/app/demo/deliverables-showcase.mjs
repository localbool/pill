// Every kind of file the Deliverable Surface draws, in one thread of a demo hub, for looking at and playing with: a
// workbook (formulas, three sheets, a filter, a list rule), a document (headings, a table, three printed pages), a
// deck (six slides, a filled shape), a PDF, Markdown, code, a CSV, a picture with a clear ground, a
// recording, a film, a 3D model, a note in an older format (RTF: Download only) and a file no adapter draws; the
// workbook and the document with two revisions each (so Compare has both sides), the workbook with a proposal
// waiting, notes on three of them, and a notice in Inbox that delivers the deck and the workbook.
//
//   node demo/run.mjs --port 8790 --dir /tmp/dlv-showcase --lean      (in one shell; wait for "app: http…")
//   node demo/deliverables-showcase.mjs --dir /tmp/dlv-showcase       (in another: seeds it, prints where to look)
//
// --dir: the folder demo/run.mjs was given (its hub's data is <dir>/hub); or --hub <hub data folder> itself.
// --port: the demo's port, for the addresses printed (default 8790). --json: the seeded ids as one line of JSON.
//
// Everything is made here, from nothing but this file and its two small clips (demo/showcase/showcase.mp4 and
// showcase.mp3, made once with ffmpeg from drawn shapes and tones): the Office files by Pill's own engine (the
// prebuilt `pill_office_wasm`, as the app writes them), the PDF, the picture and the model by hand. All of it made up:
// no real names, no real figures. It goes through the hub's own program (`pill-hub cmd … --data`), as the member or as
// the thread, the way the hub's agents would (test/deliverables-seed.mjs). Needs the release build of `pill-hub`
// (pill/target/release, as demo/run.mjs does).

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { crc32, deflateRawSync, deflateSync, inflateRawSync } from "node:zlib";
import { cmd, hubRead, registerKept, rows, uploadKept } from "../test/deliverables-seed.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const J = JSON.stringify;
const sha = (b) => createHash("sha256").update(b).digest("hex");

export const THREAD_TITLE = "File Format Showcase";

const MIME = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  pdf: "application/pdf",
  md: "text/markdown",
  ts: "text/typescript",
  csv: "text/csv",
  png: "image/png",
  mp3: "audio/mpeg",
  mp4: "video/mp4",
  glb: "model/gltf-binary",
  rtf: "application/rtf",
  bin: "application/octet-stream",
};

// ------------------------------------------------------------------------------------------------- Pill Office

let engine = null;
/** Pill's own Office engine, as the app runs it: the prebuilt WebAssembly, read once. */
async function office() {
  if (engine) return engine;
  const dir = resolve(here, "../src/deliverables/office/wasm");
  const mod = await import(pathToFileURL(join(dir, "pill_office_wasm.js")).href);
  mod.initSync({ module: readFileSync(join(dir, "pill_office_wasm_bg.wasm")) });
  engine = mod;
  return mod;
}
/** The engine's refusal is a plain object: said as an Error, so a seed that fails says why. */
function apply(o, bytes, ops) {
  try {
    return Buffer.from(o.apply_operations(bytes, J(ops)));
  } catch (e) {
    throw new Error(`the engine refused a seed edit: ${J(e).slice(0, 600)}`);
  }
}

/** A zip's entries, read (stored or deflated). */
function zipEntries(bytes) {
  const buf = Buffer.from(bytes);
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error("not a zip");
  const count = buf.readUInt16LE(eocd + 10);
  let at = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let k = 0; k < count; k++) {
    const method = buf.readUInt16LE(at + 10);
    const csize = buf.readUInt32LE(at + 20);
    const nameLen = buf.readUInt16LE(at + 28);
    const extra = buf.readUInt16LE(at + 30);
    const comment = buf.readUInt16LE(at + 32);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.subarray(at + 46, at + 46 + nameLen).toString("utf8");
    const lNameLen = buf.readUInt16LE(local + 26);
    const lExtra = buf.readUInt16LE(local + 28);
    const raw = buf.subarray(local + 30 + lNameLen + lExtra, local + 30 + lNameLen + lExtra + csize);
    entries.push({ name, data: method === 8 ? inflateRawSync(raw) : Buffer.from(raw) });
    at += 46 + nameLen + extra + comment;
  }
  return entries;
}
/** A zip of these entries, deflated. */
function zipOf(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const n = Buffer.from(name, "utf8");
    const packed = deflateRawSync(data);
    const crc = crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0x0800, 6);
    head.writeUInt16LE(8, 8);
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(packed.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(n.length, 26);
    locals.push(head, n, packed);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(8, 10);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(packed.length, 20);
    c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(offset, 42);
    centrals.push(c, n);
    offset += 30 + n.length + packed.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
/** One part of an Office file rewritten as text (`edit` gets its XML and returns the new one). */
function rewritePart(bytes, part, edit) {
  const entries = zipEntries(bytes);
  const e = entries.find((x) => x.name === part);
  if (!e) throw new Error(`no ${part} in the file`);
  const next = edit(e.data.toString("utf8"));
  if (next === e.data.toString("utf8")) throw new Error(`${part} was not changed: its markup is not what this seed expects`);
  e.data = Buffer.from(next, "utf8");
  return zipOf(entries);
}

// --------------------------------------------------------------------------------------------------- workbook

const REGIONS = [
  ["Gulf", "Noor Haddad", 42000, 31200, "On track"],
  ["Levant", "Sami Aziz", 25000, 14980, "At risk"],
  ["Maghreb", "Lina Farouk", 18000, 2100, "On track"],
  ["Sahel", "Omar Diallo", 12000, 11900, "Over"],
  ["Nile", "Mona Said", 30000, 9000, "On track"],
  ["Horn", "Yusuf Abdi", 8000, 7600, "At risk"],
  ["Anatolia", "Elif Kaya", 21000, 12400, "On track"],
  ["Caucasus", "Nino Beridze", 9500, 3100, "On track"],
];

/**
 * "Q4 budget.xlsx": a Budget sheet (a filter over its rows, a list rule on Status, formulas for what is left and what
 * is used, totals), Headcount and Assumptions. `tweak` changes a few cells, for a second and a proposed revision.
 */
async function workbook(tweak = []) {
  const o = await office();
  let b = Buffer.from(o.create_blank("xlsx"));
  const first = o.inspect_document(b).workbook.sheets[0].name;
  const S = { name: "Budget" };
  const ops = [{ op: "xlsx_rename_sheet", sheet: { name: first }, new_name: "Budget" }];
  // A cell's value as the engine takes one: a number, or words; `=…` is a formula.
  const put = (sheet, cell, v) =>
    ops.push(typeof v === "string" && v.startsWith("=") ? { op: "xlsx_set_cell_formula", sheet, cell, formula: v.slice(1) } : { op: "xlsx_set_cell_value", sheet, cell, value: typeof v === "number" ? { type: "number", value: v } : { type: "text", value: String(v) } });
  ["Region", "Owner", "Budget", "Spent", "Left", "Used", "Status"].forEach((h, c) => put(S, `${String.fromCharCode(65 + c)}1`, h));
  REGIONS.forEach((r, i) => {
    const n = i + 2;
    put(S, `A${n}`, r[0]);
    put(S, `B${n}`, r[1]);
    put(S, `C${n}`, r[2]);
    put(S, `D${n}`, r[3]);
    put(S, `E${n}`, `=C${n}-D${n}`);
    put(S, `F${n}`, `=D${n}/C${n}`);
    put(S, `G${n}`, r[4]);
  });
  const last = REGIONS.length + 1;
  const total = last + 1;
  put(S, `A${total}`, "Total");
  for (const c of ["C", "D", "E"]) put(S, `${c}${total}`, `=SUM(${c}2:${c}${last})`);
  put(S, `F${total}`, `=D${total}/C${total}`);
  ops.push({ op: "xlsx_set_cell_style", sheet: S, range: "A1:G1", style: { bold: true, fill_color: "E7E7E2" } });
  ops.push({ op: "xlsx_set_cell_style", sheet: S, range: `A${total}:G${total}`, style: { bold: true } });
  ops.push({ op: "xlsx_set_number_format", sheet: S, range: `C2:E${total}`, format_code: "#,##0" });
  ops.push({ op: "xlsx_set_number_format", sheet: S, range: `F2:F${total}`, format_code: "0.0%" });

  ops.push({ op: "xlsx_add_sheet", name: "Headcount" });
  const H = { name: "Headcount" };
  [["Team", "Q3", "Q4", "Change"], ["Sales", 14, 17, "=C2-B2"], ["Support", 9, 9, "=C3-B3"], ["Product", 11, 13, "=C4-B4"], ["Operations", 6, 7, "=C5-B5"], ["Total", "=SUM(B2:B5)", "=SUM(C2:C5)", "=SUM(D2:D5)"]].forEach((row, r) =>
    row.forEach((v, c) => put(H, `${String.fromCharCode(65 + c)}${r + 1}`, v)),
  );
  ops.push({ op: "xlsx_set_cell_style", sheet: H, range: "A1:D1", style: { bold: true, fill_color: "E7E7E2" } });
  ops.push({ op: "xlsx_set_cell_style", sheet: H, range: "A6:D6", style: { bold: true } });

  ops.push({ op: "xlsx_add_sheet", name: "Assumptions" });
  const A = { name: "Assumptions" };
  [["Assumption", "Value"], ["Growth on the quarter", 0.18], ["Hiring freeze lifts", "November"], ["Exchange rate held at", 3.67], ["Contingency", 0.05]].forEach((row, r) => row.forEach((v, c) => put(A, `${String.fromCharCode(65 + c)}${r + 1}`, v)));
  ops.push({ op: "xlsx_set_cell_style", sheet: A, range: "A1:B1", style: { bold: true, fill_color: "E7E7E2" } });
  ops.push({ op: "xlsx_set_number_format", sheet: A, range: "B2", format_code: "0%" });
  ops.push({ op: "xlsx_set_number_format", sheet: A, range: "B5", format_code: "0%" });
  for (const [sheet, cell, v] of tweak) put({ name: sheet }, cell, v);
  b = apply(o, b, ops);

  // What the engine has no operation for, written as the file's own markup: the filter over the Budget rows, the list
  // rule on Status, a wider first two columns, and the ask to calculate on open (the formulas above carry no results).
  const sheetPart = (() => {
    const rels = zipEntries(b).find((e) => e.name === "xl/_rels/workbook.xml.rels")?.data.toString("utf8") ?? "";
    const wb = zipEntries(b).find((e) => e.name === "xl/workbook.xml")?.data.toString("utf8") ?? "";
    const rid = /<sheet\b[^>]*name="Budget"[^>]*r:id="([^"]+)"/.exec(wb)?.[1] ?? /<sheet\b[^>]*r:id="([^"]+)"[^>]*name="Budget"/.exec(wb)?.[1];
    const target = rid ? new RegExp(`<Relationship\\b[^>]*Id="${rid}"[^>]*Target="([^"]+)"`).exec(rels)?.[1] ?? new RegExp(`<Relationship\\b[^>]*Target="([^"]+)"[^>]*Id="${rid}"`).exec(rels)?.[1] : null;
    if (!target) throw new Error("the Budget sheet's part was not found");
    return target.startsWith("/") ? target.slice(1) : `xl/${target}`;
  })();
  b = rewritePart(b, sheetPart, (xml) => {
    let out = xml.replace(
      "</sheetData>",
      `</sheetData><autoFilter ref="A1:G${last}"/><dataValidations count="1"><dataValidation type="list" allowBlank="1" showErrorMessage="1" errorTitle="Status" error="Pick On track, At risk or Over" sqref="G2:G${last}"><formula1>"On track,At risk,Over"</formula1></dataValidation></dataValidations>`,
    );
    if (!/<cols>/.test(out)) out = out.replace("<sheetData", '<cols><col min="1" max="1" width="13" customWidth="1"/><col min="2" max="2" width="16" customWidth="1"/></cols><sheetData');
    return out;
  });
  b = rewritePart(b, "xl/workbook.xml", (xml) => {
    let out = xml;
    if (!/<definedNames>/.test(out)) out = out.replace("</sheets>", `</sheets><definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">Budget!$A$1:$G$${last}</definedName></definedNames>`);
    out = /<calcPr\b/.test(out) ? out.replace(/<calcPr\b[^>]*\/>/, '<calcPr calcId="191029" fullCalcOnLoad="1"/>') : out.replace("</workbook>", '<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>');
    return out;
  });
  return b;
}

// --------------------------------------------------------------------------------------------------- document

const X = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A table of the document's own markup: a bold first row, hairline rules. */
function docTable(table) {
  const widths = [2600, 2100, 2100, 2100];
  const cell = (text, w, bold) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/></w:tcPr><w:p><w:r>${bold ? "<w:rPr><w:b/></w:rPr>" : ""}<w:t xml:space="preserve">${X(text)}</w:t></w:r></w:p></w:tc>`;
  const border = (side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="BFBFB8"/>`;
  return (
    `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map(border).join("")}</w:tblBorders></w:tblPr>` +
    `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>` +
    table.map((row, r) => `<w:tr>${row.map((t, c) => cell(t, widths[c] ?? 2100, r === 0)).join("")}</w:tr>`).join("") +
    "</w:tbl>"
  );
}

/**
 * "Board letter.docx": a title, three headed sections of paragraphs (long enough for three printed pages), a table
 * after the first section. `growth` is the figure its second revision changes; `signed` adds its last line. `field`
 * ends it with a page-number field: the engine keeps a field as it is (crates/office `capabilities.rs`), so that
 * letter's strip carries "Some parts view only" (`seedLetterWithField`).
 */
async function letter({ growth = "18%", signed = false, field = false } = {}) {
  const o = await office();
  const body = [
    ["Where we stand", [`Revenue grew ${growth} on the quarter, led by the Gulf region. Spend stayed inside the plan everywhere but the Sahel, where field travel ran ahead of the budget, and the Levant, where hiring ran ahead of it by two roles.`, "Eight regions now report on one calendar. Each closed its books inside five working days of the quarter's end, which is two days sooner than the last quarter and the first time every region has made the date.", "Cash held up. Collections ran at ninety-four days in the summer and at seventy-one by the end of September, after the two largest accounts moved to quarterly billing in advance."]],
    ["What changed", ["The Maghreb line is new. It opened in August with one partner and a budget of eighteen thousand, of which a little over two thousand is spent. Its first orders are due in November.", "Support moved from four regional queues to one. First answers now come inside an hour during the working day in every region, where the slowest queue took most of a morning before the change.", "Pricing was simplified from eleven plans to four. Nobody was moved to a dearer plan; about a fifth of accounts pay a little less than they did, and the number of billing questions fell by half.", "Two suppliers were replaced after the spring's delays. Both new contracts carry a penalty for late delivery and a right to leave at ninety days."]],
    ["What comes next", ["We ask the board to approve the Maghreb line for the year and to move two thousand from the Levant to cover its launch. The detail is in the workbook that comes with this letter, region by region.", "Hiring opens again in November for seven roles: three in sales, two in product and one each in support and operations. No role is opened before the one it reports to is filled.", "The fourth quarter's risks are the exchange rate, which the plan holds at 3.67, and the two renewals due in December. Both accounts have said they mean to renew; neither has signed.", "The next letter follows the year's close, in the third week of January."]],
  ];
  const ops = [
    { op: "docx_replace_text_range", block_index: 0, start: 0, end: 0, expect_text: "", new_text: "Quarterly letter to the board" },
    { op: "docx_set_paragraph_style", block_index: 0, style_id: "Title" },
  ];
  let at = 0;
  let tableAfter = 0;
  for (const [head, paras] of body) {
    ops.push({ op: "docx_insert_paragraph_after", block_index: at++, text: head, style_id: "Heading1" });
    for (const p of paras) ops.push({ op: "docx_insert_paragraph_after", block_index: at++, text: `${p} ${p.length < 260 ? "The figures behind each line are in the workbook, and the notes on it say where a number is still an estimate." : ""}`.trim() });
    if (head === "Where we stand") tableAfter = at;
  }
  ops.push({ op: "docx_insert_paragraph_after", block_index: at++, text: "Thank you for your time." });
  if (signed) ops.push({ op: "docx_insert_paragraph_after", block_index: at++, text: "Signed for the finance team." });
  ops.push({ op: "docx_set_run_format", block_index: 2, start: 0, end: `Revenue grew ${growth}`.length, format: { bold: true } });
  let b = apply(o, o.create_blank("docx"), ops);
  // The table goes in as the document's own markup, after the first section's last paragraph: the engine edits a
  // table's cells and has no operation that makes one.
  const table = docTable([["Region", "Budget", "Spent", "Left"], ...REGIONS.slice(0, 5).map((r) => [r[0], r[2].toLocaleString("en-US"), r[3].toLocaleString("en-US"), (r[2] - r[3]).toLocaleString("en-US")])]);
  b = rewritePart(b, "word/document.xml", (xml) => {
    let seen = 0;
    return xml.replace(/<\/w:p>/g, (m) => (++seen === tableAfter + 1 ? `${m}${table}` : m));
  });
  // The field goes in as markup too, in a last paragraph of its own (before the section's properties, which end a body).
  if (field) b = rewritePart(b, "word/document.xml", (xml) => xml.replace(/<w:sectPr\b|<\/w:body>/, (m) => `<w:p><w:r><w:t xml:space="preserve">Page </w:t></w:r><w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p>${m}`));
  return b;
}

// ------------------------------------------------------------------------------------------------------- deck

/**
 * "Launch Review Deck.pptx": six slides from the blank deck's title slide, one filled box. No speaker notes: the blank
 * deck has no notes master to base a notes page on, so the engine has nowhere to write them.
 */
async function deck() {
  const o = await office();
  let b = Buffer.from(o.create_blank("pptx"));
  const shapes = o.inspect_document(b).deck.slides[0].shapes.filter((x) => x.has_text_frame);
  const title = shapes[0]?.shape_index;
  const sub = shapes[1]?.shape_index;
  const slides = [
    ["Launch review", "Q4, the Gulf first"],
    ["Where we stand", "Revenue up 18% on the quarter\nEight regions on one calendar\nCollections down to 71 days"],
    ["Three steps to launch", "Price: four plans, not eleven\nPartners: one in each new region\nPeople: seven roles from November"],
    ["What it costs", "Maghreb: 18,000 for the year\nMoved from the Levant: 2,000\nContingency held at 5%"],
    ["Risks", "The exchange rate, held at 3.67\nTwo renewals due in December\nSupplier lead times through winter"],
    ["What we ask", "Approve the Maghreb line\nMove 2,000 from the Levant\nOpen hiring in November"],
  ];
  // Five copies of the title slide first, then each slide's words: a copy keeps the layout and its two text shapes.
  const ops = [];
  for (let i = 1; i < slides.length; i++) ops.push({ op: "pptx_duplicate_slide", slide_index: i - 1 });
  b = apply(o, b, ops);
  const words = [];
  slides.forEach(([t, s], i) => {
    if (title !== undefined) words.push({ op: "pptx_replace_shape_text", slide_index: i, shape: { index: title }, new_text: t });
    if (sub !== undefined) words.push({ op: "pptx_replace_shape_text", slide_index: i, shape: { index: sub }, new_text: s });
  });
  words.push({ op: "pptx_add_text_box", slide_index: 2, x: 914400, y: 5_300_000, cx: 6_400_800, cy: 700_000, text: "Decision needed this week" });
  b = apply(o, b, words);
  // The box just added, filled: the newest text shape on the third slide.
  const added = o.inspect_document(b).deck.slides[2].shapes.filter((x) => x.has_text_frame).at(-1);
  if (added) b = apply(o, b, [{ op: "pptx_set_shape_style", slide_index: 2, shape: typeof added.shape_id === "number" ? { id: added.shape_id } : { index: added.shape_index }, style: { fill: "1F2937", text: { color: "FFFFFF", bold: true } } }]);
  return b;
}

// -------------------------------------------------------------------------------------------------------- PDF

/** "Launch brief.pdf": three pages of plain words in the PDF's own standard faces, a ruled table on the second. */
function pdf() {
  const W = 612;
  const H = 792;
  const esc = (s) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const wrap = (text, most) => {
    const lines = [];
    let line = "";
    for (const word of text.split(" ")) {
      if ((line + " " + word).trim().length > most) {
        lines.push(line);
        line = word;
      } else line = (line + " " + word).trim();
    }
    if (line) lines.push(line);
    return lines;
  };
  const page = (title, paras, table) => {
    let y = H - 96;
    let s = `BT /F2 22 Tf 72 ${y} Td (${esc(title)}) Tj ET\n`;
    y -= 40;
    for (const p of paras) {
      for (const line of wrap(p, 86)) {
        s += `BT /F1 11 Tf 72 ${y} Td (${esc(line)}) Tj ET\n`;
        y -= 16;
      }
      y -= 10;
    }
    if (table) {
      const cols = [72, 252, 352, 452];
      y -= 6;
      table.forEach((row, r) => {
        row.forEach((cell, c) => (s += `BT /${r === 0 ? "F2" : "F1"} 11 Tf ${cols[c]} ${y} Td (${esc(String(cell))}) Tj ET\n`));
        s += `0.75 G 0.5 w 72 ${y - 6} m 540 ${y - 6} l S\n`;
        y -= 22;
      });
    }
    return s;
  };
  const pages = [
    page("Launch brief", ["This brief is what goes to the regional leads a week before launch. It says what opens, when, and who answers for each part of it.", "The Gulf opens first, on the second Monday of the quarter. The Levant and the Nile follow a fortnight apart. The Maghreb opens last, with its one partner, once its first orders have shipped.", "Nothing here is a commitment to a customer. Dates given to customers come from the regional lead, after the readiness check on the last page."]),
    page("Regions and dates", ["Each region opens when its three checks are done: price list published, partner contract signed, support queue staffed for the first two weeks."], [["Region", "Opens", "Lead", "Checks"], ["Gulf", "Week 2", "Noor Haddad", "3 of 3"], ["Levant", "Week 4", "Sami Aziz", "2 of 3"], ["Nile", "Week 6", "Mona Said", "2 of 3"], ["Maghreb", "Week 9", "Lina Farouk", "1 of 3"]]),
    page("Readiness check", ["Run this check on the Thursday before a region opens. A region with any line unanswered does not open that Monday; it moves a fortnight.", "One: the price list on the region's page matches the workbook's Budget sheet, plan for plan. Two: the partner has signed, and the signed copy is in the region's folder. Three: the support rota for the first two weeks names a person for every working hour.", "Send the answers to the launch thread. The decision to open is the regional lead's, said there."]),
  ];
  const objs = [];
  const add = (body) => (objs.push(body), objs.length);
  const font1 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const font2 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  const pagesId = objs.length + 1 + pages.length * 2;
  const kids = [];
  for (const content of pages) {
    const c = add(`<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}endstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${font1} 0 R /F2 ${font2} 0 R >> >> /Contents ${c} 0 R >>`));
  }
  add(`<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`);
  const catalog = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  const info = add("<< /Title (Launch brief) /Producer (Pill demo) >>");
  let out = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
  const offsets = [];
  objs.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, "latin1"));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

// ---------------------------------------------------------------------------------------------------- picture

/** A PNG of `w` by `h` RGBA pixels (`rgba`: a Buffer of w*h*4). */
function png(w, h, rgba) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head[8] = 8;
  head[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

/** "Launch key art.png": three capsules on a clear ground (so Checkerboard has something to show), 1200 by 800. */
function picture() {
  const w = 1200;
  const h = 800;
  const px = Buffer.alloc(w * h * 4);
  // Each capsule: its centre, half its straight length, its radius, its tilt, its colour and how solid it is.
  const caps = [
    { cx: 470, cy: 300, half: 210, r: 78, tilt: -0.32, rgb: [90, 92, 84], a: 1 },
    { cx: 640, cy: 420, half: 250, r: 92, tilt: -0.32, rgb: [159, 161, 151], a: 1 },
    { cx: 760, cy: 560, half: 170, r: 64, tilt: -0.32, rgb: [122, 124, 114], a: 0.6 },
  ];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (const c of caps) {
        const dx = x + 0.5 - c.cx;
        const dy = y + 0.5 - c.cy;
        const u = dx * Math.cos(c.tilt) + dy * Math.sin(c.tilt);
        const v = -dx * Math.sin(c.tilt) + dy * Math.cos(c.tilt);
        const d = Math.hypot(Math.max(Math.abs(u) - c.half, 0), v) - c.r;
        // One pixel of soft edge.
        const cover = Math.max(0, Math.min(1, 0.5 - d)) * c.a;
        if (cover <= 0) continue;
        const na = cover + a * (1 - cover);
        r = (c.rgb[0] * cover + r * a * (1 - cover)) / na;
        g = (c.rgb[1] * cover + g * a * (1 - cover)) / na;
        b = (c.rgb[2] * cover + b * a * (1 - cover)) / na;
        a = na;
      }
      const i = (y * w + x) * 4;
      px[i] = Math.round(r);
      px[i + 1] = Math.round(g);
      px[i + 2] = Math.round(b);
      px[i + 3] = Math.round(a * 255);
    }
  }
  return png(w, h, px);
}

// ------------------------------------------------------------------------------------------------------ model

/** "Capsule.glb": a capsule (two half spheres on a tube), 32 round by 24 along, one quiet material. */
function model() {
  const round = 32;
  const rings = 12;
  const radius = 0.5;
  const half = 0.9;
  const pos = [];
  const nor = [];
  const idx = [];
  const ring = (lat, offset) => {
    for (let j = 0; j <= round; j++) {
      const lon = (j / round) * Math.PI * 2;
      const nx = Math.cos(lat) * Math.cos(lon);
      const ny = Math.sin(lat);
      const nz = Math.cos(lat) * Math.sin(lon);
      pos.push(nx * radius, ny * radius + offset, nz * radius);
      nor.push(nx, ny, nz);
    }
  };
  // The upper half sphere from its pole down to the tube, then the lower one from the tube down to its pole.
  for (let i = 0; i <= rings; i++) ring(Math.PI / 2 - (i / rings) * (Math.PI / 2), half);
  for (let i = 0; i <= rings; i++) ring(-(i / rings) * (Math.PI / 2), -half);
  const rows_ = (rings + 1) * 2;
  for (let i = 0; i < rows_ - 1; i++) {
    for (let j = 0; j < round; j++) {
      const a = i * (round + 1) + j;
      const b = a + round + 1;
      idx.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }
  const posB = Buffer.from(new Float32Array(pos).buffer);
  const norB = Buffer.from(new Float32Array(nor).buffer);
  const idxB = Buffer.from(new Uint16Array(idx).buffer);
  const pad = (buf, fill = 0) => (buf.length % 4 ? Buffer.concat([buf, Buffer.alloc(4 - (buf.length % 4), fill)]) : buf);
  const bin = Buffer.concat([pad(posB), pad(norB), pad(idxB)]);
  const count = pos.length / 3;
  const gltf = {
    asset: { version: "2.0", generator: "Pill demo" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    // Lying on its side, turned a little: a pill, not a post.
    nodes: [{ mesh: 0, name: "Capsule", rotation: [0, 0.2588, 0.6830, 0.6830].map((v, i, q) => v / Math.hypot(...q)) }],
    meshes: [{ name: "Capsule", primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [{ name: "Paper", pbrMetallicRoughness: { baseColorFactor: [0.86, 0.86, 0.83, 1], metallicFactor: 0, roughnessFactor: 0.55 } }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posB.length, target: 34962 },
      { buffer: 0, byteOffset: pad(posB).length, byteLength: norB.length, target: 34962 },
      { buffer: 0, byteOffset: pad(posB).length + pad(norB).length, byteLength: idxB.length, target: 34963 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count, type: "VEC3", min: [-radius, -(half + radius), -radius], max: [radius, half + radius, radius] },
      { bufferView: 1, componentType: 5126, count, type: "VEC3" },
      { bufferView: 2, componentType: 5123, count: idx.length, type: "SCALAR" },
    ],
  };
  const json = pad(Buffer.from(J(gltf), "utf8"), 0x20);
  const head = Buffer.alloc(12);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + 8 + json.length + 8 + bin.length, 8);
  const chunkHead = (len, type) => {
    const c = Buffer.alloc(8);
    c.writeUInt32LE(len, 0);
    c.writeUInt32LE(type, 4);
    return c;
  };
  return Buffer.concat([head, chunkHead(json.length, 0x4e4f534a), json, chunkHead(bin.length, 0x004e4942), bin]);
}

// ------------------------------------------------------------------------------------------------------- text

const MARKDOWN = `# Launch plan

The Gulf opens first, on the second Monday of the quarter. Each region after it opens when its three checks are done.

## The three checks

1. **Price list** published on the region's page, plan for plan.
2. **Partner contract** signed, and the signed copy in the region's folder.
3. **Support rota** naming a person for every working hour of the first two weeks.

## Regions

| Region  | Opens  | Lead        | Checks |
| ------- | ------ | ----------- | ------ |
| Gulf    | Week 2 | Noor Haddad | 3 of 3 |
| Levant  | Week 4 | Sami Aziz   | 2 of 3 |
| Nile    | Week 6 | Mona Said   | 2 of 3 |
| Maghreb | Week 9 | Lina Farouk | 1 of 3 |

## How a region opens

\`\`\`mermaid
flowchart LR
  A[Thursday check] --> B{All three done?}
  B -- yes --> C[Opens on Monday]
  B -- no --> D[Moves a fortnight]
  D --> A
\`\`\`

## Still open

- [x] Four plans in place of eleven
- [x] One support queue for every region
- [ ] Maghreb partner's first orders shipped
- [ ] December renewals signed

> A region with any line unanswered does not open that Monday.

The price for a plan comes from \`priceFor(plan, seats)\` in \`pricing.ts\`:

\`\`\`ts
const monthly = priceFor("team", 12); // 12 seats on Team
\`\`\`
`;

const CODE = `// What a plan costs for a number of seats: the plan's own price a seat, less its volume step.

export type Plan = "solo" | "team" | "business" | "enterprise";

interface Step {
  /** From this many seats... */
  from: number;
  /** ...this much comes off each seat. */
  off: number;
}

const SEAT: Readonly<Record<Plan, number>> = { solo: 12, team: 10, business: 18, enterprise: 30 };

const STEPS: readonly Step[] = [
  { from: 50, off: 0.2 },
  { from: 20, off: 0.1 },
  { from: 10, off: 0.05 },
];

/** The monthly price of \`plan\` for \`seats\` people, in whole cents. */
export function priceFor(plan: Plan, seats: number): number {
  if (!Number.isInteger(seats) || seats < 1) throw new RangeError("seats must be a whole number, one or more");
  if (plan === "solo" && seats > 1) throw new RangeError("Solo is for one person");
  const step = STEPS.find((s) => seats >= s.from);
  const each = SEAT[plan] * (1 - (step?.off ?? 0));
  return Math.round(each * seats * 100);
}

/** The plans a team of \`seats\` may choose from, cheapest first. */
export function plansFor(seats: number): Plan[] {
  const all: Plan[] = seats === 1 ? ["solo", "team", "business", "enterprise"] : ["team", "business", "enterprise"];
  return all.sort((a, b) => priceFor(a, seats) - priceFor(b, seats));
}
`;

/** "Regional orders.csv": sixty rows of made-up orders. */
/** A note in an older format (RTF): no adapter draws one, so the surface offers its Download. */
const RTF = String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0\fswiss Helvetica;}}
{\stylesheet{\s0\f0\fs24 Normal;}{\s1\f0\fs40\b heading 1;}{\s2\f0\fs28\b heading 2;}}
\pard\s1\sa240\f0\fs40\b Press note\b0\par
\pard\s0\sa160\f0\fs24 The spring release reaches all five regions on the same morning, with one price list.\par
\pard\s2\sb200\sa120\f0\fs28\b What changes\b0\par
\pard\s0\sa160\f0\fs24 Orders placed before noon ship the same day. Returns stay free for thirty days.\par
\pard\s2\sb200\sa120\f0\fs28\b What stays\b0\par
\pard\s0\sa160\f0\fs24 The regional teams keep their own calendars and their own launch events.\par
\pard\s0\sa160\f0\fs24 Questions go to press@example.com.\par
}
`;

function csv() {
  const channels = ["Direct", "Partner", "Online"];
  const months = ["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"];
  const out = ["Region,Channel,Month,Orders,Units,Revenue,Status"];
  let n = 0;
  for (const m of months) {
    for (const r of REGIONS.slice(0, 5)) {
      for (const c of channels.slice(0, 2)) {
        n++;
        const orders = 8 + ((n * 7) % 23);
        const units = orders * (3 + (n % 5));
        out.push([r[0], c, m, orders, units, (units * (118 + ((n * 13) % 40))).toFixed(2), n % 9 === 0 ? "Late" : n % 4 === 0 ? "Open" : "Shipped"].join(","));
      }
    }
  }
  return `${out.join("\n")}\n`;
}

// ------------------------------------------------------------------------------------------------------ files

/**
 * Every file of the showcase, made: `revisions` are its committed bytes in order (each with the summary its revision
 * says), `proposed` a revision that waits on a decision, `notes` what the agent left on its head.
 */
export async function showcaseFiles() {
  const clip = (name) => readFileSync(join(here, "showcase", name));
  return [
    {
      key: "xlsx",
      name: "Q4 budget.xlsx",
      mime: MIME.xlsx,
      revisions: [
        { bytes: await workbook([["Budget", "C3", 27000], ["Budget", "D7", 6900]]), summary: "First cut of the Q4 budget", headline: "First cut" },
        { bytes: await workbook(), summary: "Levant trimmed to 25,000, Horn's spend brought up to date", headline: "Levant and Horn updated" },
      ],
      proposed: { bytes: await workbook([["Budget", "C3", 23000], ["Budget", "C4", 20000]]), summary: "Moved 2,000 from the Levant to the Maghreb", headline: "Levant to Maghreb" },
      notes: [{ selector: { kind: "whole" }, body: "Check the Sahel spend against the October actuals before this goes to the board." }],
    },
    {
      key: "docx",
      name: "Board letter.docx",
      mime: MIME.docx,
      revisions: [
        { bytes: await letter({ growth: "18%" }), summary: "First draft of the letter", headline: "First draft" },
        { bytes: await letter({ growth: "21%", signed: true }), summary: "Growth figure updated to 21%, signed", headline: "Growth figure and signature" },
      ],
      notes: [{ selector: { kind: "whole" }, body: "The table stops at five regions on purpose: the other three are in the workbook." }],
    },
    {
      key: "pptx",
      name: "Launch Review Deck.pptx",
      mime: MIME.pptx,
      revisions: [{ bytes: await deck(), summary: "Six slides for Thursday's review", headline: "Six slides" }],
      notes: [{ selector: { kind: "slide", slide_index: 2 }, body: "Slide 3 is the one to rehearse: two minutes, no more." }],
    },
    { key: "pdf", name: "Launch brief.pdf", mime: MIME.pdf, revisions: [{ bytes: pdf(), summary: "The brief for the regional leads", headline: "Three pages" }] },
    { key: "md", name: "Launch plan.md", mime: MIME.md, revisions: [{ bytes: Buffer.from(MARKDOWN, "utf8"), summary: "The plan, with the regions' dates", headline: "Plan" }] },
    { key: "ts", name: "pricing.ts", mime: MIME.ts, revisions: [{ bytes: Buffer.from(CODE, "utf8"), summary: "Seat pricing with volume steps", headline: "Pricing" }] },
    { key: "csv", name: "Regional orders.csv", mime: MIME.csv, revisions: [{ bytes: Buffer.from(csv(), "utf8"), summary: "Orders by region, channel and month", headline: "Sixty rows" }] },
    { key: "png", name: "Launch key art.png", mime: MIME.png, revisions: [{ bytes: picture(), summary: "Key art on a clear ground", headline: "Key art" }] },
    { key: "mp3", name: "Narration take.mp3", mime: MIME.mp3, revisions: [{ bytes: clip("showcase.mp3"), summary: "Eight seconds to listen to", headline: "Take one" }] },
    { key: "mp4", name: "Launch film.mp4", mime: MIME.mp4, revisions: [{ bytes: clip("showcase.mp4"), summary: "Six seconds of the film", headline: "First cut" }] },
    { key: "glb", name: "Capsule.glb", mime: MIME.glb, revisions: [{ bytes: model(), summary: "The capsule, to turn round", headline: "Model" }] },
    { key: "rtf", name: "Press note.rtf", mime: MIME.rtf, revisions: [{ bytes: Buffer.from(RTF, "latin1"), summary: "The press note, in an older format", headline: "Press note" }] },
    { key: "other", name: "Launch archive.pillpack", mime: MIME.bin, revisions: [{ bytes: Buffer.from("PILLPACK\u0000made-up bytes no adapter draws\n".repeat(64), "utf8"), summary: "A file with no preview", headline: "Archive" }] },
  ];
}

// ----------------------------------------------------------------------------------------------------- seeding

/** The first string that looks like `<prefix>_…` anywhere in a command's output. */
function idIn(v, prefix) {
  const m = J(v).match(new RegExp(`"(${prefix}_[0-9A-HJKMNP-TV-Z]{26})"`));
  return m ? m[1] : null;
}

/**
 * Seeds the showcase into the demo hub whose data folder is `hub`: the thread, every file as its deliverable with its
 * revisions, the notes, and a notice that delivers the deck and the workbook. Gives back the ids: `project`, `thread`,
 * `notice`, and by each file's key `{ deliverable, name, revs, head, proposal }`.
 */
export async function seedShowcase(hub, { log = () => {} } = {}) {
  const project = rows(hub, "project")[0]?.id ?? null;
  const title = THREAD_TITLE;
  cmd(hub, "thread.create", { ...(project ? { project } : { project: null }), title, harness: "claude-code" });
  const thread = rows(hub, "thread").filter((t) => t.title === title).at(-1)?.id;
  if (!thread) throw new Error("the thread was not made");
  const out = { project, thread, notice: null, files: {} };

  for (const f of await showcaseFiles()) {
    const first = uploadKept(hub, f.name, f.mime, f.revisions[0].bytes);
    const reg = cmd(hub, "deliverable.register", { ...(project ? { project } : {}), thread, name: f.name, media_type: f.mime, source: { kind: "artifact", attachment: first } }, thread);
    const deliverable = idIn(reg, "del");
    if (!deliverable) throw new Error(`deliverable.register gave no id for ${f.name}: ${J(reg).slice(0, 600)}`);
    const detail = () => hubRead(hub, "deliverables.get", { deliverable });
    const revs = [];
    let head = null;
    const all = [...f.revisions.map((r) => ({ ...r, proposed: false })), ...(f.proposed ? [{ ...f.proposed, proposed: true }] : [])];
    all.forEach((r, i) => {
      const att = i === 0 ? first : uploadKept(hub, f.name, f.mime, r.bytes);
      cmd(
        hub,
        "deliverable.commit_revision",
        {
          deliverable,
          ...(r.proposed ? { state: "proposed" } : {}),
          content_ref: { kind: "attachment", attachment: att },
          sha256: sha(r.bytes),
          byte_size: r.bytes.length,
          summary: r.summary,
          change_set_summary: { headline: r.headline, changed_count: i + 1 },
          ...(head ? { expect_head: head } : {}),
        },
        thread,
      );
      const d = detail();
      const rev = r.proposed ? (d.proposed ?? []).map((p) => p.id).find((id) => !revs.includes(id)) : (d.head?.id ?? d.deliverable?.head_revision);
      if (!rev) throw new Error(`no revision read back for ${f.name} after commit ${i + 1}: ${J(d).slice(0, 600)}`);
      revs.push(rev);
      if (!r.proposed) head = rev;
    });
    for (const n of f.notes ?? []) {
      try {
        cmd(hub, "deliverable.note_add", { deliverable, revision: head, selector: n.selector, body: n.body, send: true }, thread);
      } catch (e) {
        log(`note on ${f.name}: ${String(e.message).slice(0, 200)}`);
      }
    }
    out.files[f.key] = { deliverable, name: f.name, revs, head, proposal: f.proposed ? revs.at(-1) : null };
    log(`${f.name}: ${deliverable} (${all.length} revision${all.length === 1 ? "" : "s"})`);
  }

  // A notice in Inbox that delivers the deck and the workbook, each pinned to its head.
  const key = `dlv-showcase-${Date.now().toString(36)}`;
  const posted = cmd(hub, "notice.post", { text: "The launch pack is ready for review: the deck for Thursday and the Q4 budget behind it.", key, ...(project ? { project } : {}), thread }, thread);
  out.notice = idIn(posted, "ntc") ?? rows(hub, "notice").find((n) => n.key === key || String(n.key ?? "").endsWith(`/${key}`))?.id ?? null;
  if (out.notice) {
    try {
      cmd(hub, "deliverable.pin", { notice: out.notice, deliverables: ["pptx", "xlsx"].map((k) => ({ deliverable: out.files[k].deliverable, revision: out.files[k].head })) });
    } catch (e) {
      log(`notice pin: ${String(e.message).slice(0, 200)}`);
    }
  }
  return out;
}

/**
 * The board letter with a page-number field, put on the hub beside the showcase's files (`seeded`: what `seedShowcase`
 * gave). Not one of the showcase's own, so no other suite's count of them changes: a suite that needs a document whose
 * strip carries the host's "Some parts view only" eye asks for it. One revision, registered in the showcase's thread.
 */
export async function seedLetterWithField(hub, seeded) {
  const name = "Board letter with a field.docx";
  const bytes = await letter({ growth: "21%", signed: true, field: true });
  return { deliverable: registerKept(hub, { project: seeded.project, thread: seeded.thread, name, mime: MIME.docx, bytes }), name };
}

/** The parts a signed Office file carries (ECMA-376 Part 2, §13): the origin, one signature, and the links to them. */
const SIG = {
  origin: "application/vnd.openxmlformats-package.digital-signature-origin",
  xml: "application/vnd.openxmlformats-package.digital-signature-xmlsignature+xml",
  rel: "http://schemas.openxmlformats.org/package/2006/relationships/digital-signature",
};

/**
 * `bytes` (an Office file) as a signed one: a signature origin and one signature in `_xmlsignatures/`, with their
 * content types and the package's link to the origin. The signature is only a frame (no digest Word would accept):
 * what the engine reads is that the parts are there (crates/office `package.rs`), and a signed file is view only as a
 * whole (`capabilities.rs`: editing would break the signature).
 */
export function signedPackage(bytes) {
  let b = rewritePart(bytes, "[Content_Types].xml", (xml) =>
    xml.replace("</Types>", `<Default Extension="sigs" ContentType="${SIG.origin}"/><Override PartName="/_xmlsignatures/sig1.xml" ContentType="${SIG.xml}"/></Types>`),
  );
  b = rewritePart(b, "_rels/.rels", (xml) => xml.replace("</Relationships>", `<Relationship Id="rIdSigOrigin" Type="${SIG.rel}/origin" Target="_xmlsignatures/origin.sigs"/></Relationships>`));
  const entries = zipEntries(b);
  entries.push(
    { name: "_xmlsignatures/origin.sigs", data: Buffer.alloc(0) },
    { name: "_xmlsignatures/_rels/origin.sigs.rels", data: Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${SIG.rel}/signature" Target="sig1.xml"/></Relationships>`, "utf8") },
    { name: "_xmlsignatures/sig1.xml", data: Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Signature xmlns="http://www.w3.org/2000/09/xmldsig#" Id="idPackageSignature"><SignedInfo><CanonicalizationMethod Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315"/><SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"/></SignedInfo><SignatureValue/></Signature>`, "utf8") },
  );
  return zipOf(entries);
}

/**
 * The board letter signed, put on the hub beside the showcase's files (`seeded`: what `seedShowcase` gave): a file
 * that is view only as a whole, so its strip carries the host's "View only" eye in place of the editor's own token,
 * on a short strip (no editing tools). Not one of the showcase's own, so no other suite's count of them changes: a
 * suite that needs it asks for it. One revision, registered in the showcase's thread.
 */
export async function seedSignedLetter(hub, seeded) {
  const name = "Board letter, signed.docx";
  const bytes = signedPackage(await letter({ growth: "21%", signed: true }));
  return { deliverable: registerKept(hub, { project: seeded.project, thread: seeded.thread, name, mime: MIME.docx, bytes }), name };
}

/** Where to look, as the app's own addresses under `base` (`http://127.0.0.1:8790/`). */
export function showcaseAddresses(seeded, base) {
  const p = seeded.project ? `p/${encodeURIComponent(seeded.project)}/` : "";
  const at = (tail) => `${base.replace(/\/$/, "")}/#/${tail}`;
  const lines = [["Thread", at(`${p}t/${seeded.thread}`)]];
  for (const f of Object.values(seeded.files)) lines.push([f.name, at(`${p}deliverable/${f.deliverable}`)]);
  for (const k of ["xlsx", "docx"]) if (seeded.files[k]) lines.push([`${seeded.files[k].name}, Compare`, at(`${p}deliverable/${seeded.files[k].deliverable}/compare`)]);
  if (seeded.notice) lines.push(["Notice in Inbox", at(`inbox/notice/${seeded.notice}`)]);
  return lines;
}

// --------------------------------------------------------------------------------------------------------- run

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (name, fallback = "") => {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 ? (process.argv[i + 1] ?? fallback) : fallback;
  };
  const hub = arg("hub") ? resolve(arg("hub")) : arg("dir") ? join(resolve(arg("dir")), "hub") : "";
  if (!hub) {
    console.error("deliverables-showcase: say which demo to seed: --dir <the folder demo/run.mjs was given> or --hub <its hub data folder>");
    process.exit(2);
  }
  const json = process.argv.includes("--json");
  const seeded = await seedShowcase(hub, { log: (line) => !json && console.log(line) });
  if (json) console.log(J(seeded));
  else {
    console.log(`\nSeeded "${THREAD_TITLE}". Open:`);
    for (const [name, url] of showcaseAddresses(seeded, `http://127.0.0.1:${arg("port", "8790")}/`)) console.log(`  ${name.padEnd(30)} ${url}`);
  }
}
