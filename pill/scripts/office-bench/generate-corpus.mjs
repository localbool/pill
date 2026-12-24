#!/usr/bin/env node
// Writes the Pill Office qualification corpus to ./corpus (10 fixtures across .xlsx/.docx/.pptx) plus
// corpus/manifest.json (SHA-256, sizes, part counts and the edit each benchmark applies). Output is deterministic
// (fixed ZIP timestamps, seeded data), so only the generator and manifest.json are committed: the fixture binaries
// are git-ignored and rebuilt byte-for-byte on demand. `node generate-corpus.mjs --check` regenerates in memory and
// fails if any fixture's manifest record differs from the committed one (or a fixture file on disk drifted).
import { writeFileSync, readFileSync, mkdirSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { packParts, makePng, esc } from "./lib/zip.mjs";
import { barChart, NS } from "./lib/common.mjs";
import { buildXlsx, S, colName } from "./lib/xlsx.mjs";
import { buildDocx, para, run, table, hyperlink, inlineImage } from "./lib/docx.mjs";
import { buildPptx, sp, pic, grp, apara, tableFrame, chartFrame, smartArtFrame, smartArtParts } from "./lib/pptx.mjs";
import { RT, CT } from "./lib/common.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "corpus");

const LOGO = makePng(96, 48, [79, 70, 229], [237, 125, 49]);
const PHOTO = makePng(160, 90, [31, 41, 55], [112, 173, 71]);

// ---------------------------------------------------------------------------------------------------------- XLSX
function simpleBudget() {
  const items = [["Rent", 6500, 6500], ["Groceries", 1800, 2140.5], ["Utilities", 650, 712.25], ["Transport", 900, 655], ["Subscriptions", 320, 389.99], ["Savings", 3000, 3000]];
  const rows = [[{ v: "Category", s: S.header }, { v: "Budget", s: S.header }, { v: "Actual", s: S.header }, { v: "Variance", s: S.header }, { v: "Status", s: S.header }]];
  items.forEach(([c, b, a], i) => {
    const r = i + 2;
    rows.push([c, { v: b, s: S.money }, { v: a, s: S.money }, { f: `C${r}-B${r}`, v: +(a - b).toFixed(2), s: S.money }, { f: `IF(C${r}>B${r},"Over","OK")`, v: a > b ? "Over" : "OK" }]);
  });
  const n = items.length + 1;
  const sumB = items.reduce((s, x) => s + x[1], 0), sumA = items.reduce((s, x) => s + x[2], 0);
  rows.push([{ v: "Total", s: S.header }, { f: `SUM(B2:B${n})`, v: sumB, s: S.money }, { f: `SUM(C2:C${n})`, v: +sumA.toFixed(2), s: S.money }, { f: `C${n + 1}-B${n + 1}`, v: +(sumA - sumB).toFixed(2), s: S.money }, ""]);
  rows.push(["Average actual", "", { f: `AVERAGE(C2:C${n})`, v: +(sumA / items.length).toFixed(6), s: S.money }]);
  rows.push(["Rent share", "", { f: `VLOOKUP("Rent",A2:C${n},3,FALSE)/C${n + 1}`, v: +(6500 / sumA).toFixed(6), s: S.pct }]);
  const rates = [["Currency", "Rate to AED"], ["USD", 3.6725], ["EUR", 3.98], ["GBP", 4.66]];
  return buildXlsx({
    title: "Simple Budget",
    sheets: [
      { name: "Budget", rows, cols: [[1, 1, 18], [2, 4, 14], [5, 5, 10]], freeze: 1, selected: true },
      { name: "Rates", rows: rates.map((r, i) => (i === 0 ? r.map((v) => ({ v, s: S.header })) : r)) },
    ],
    definedNames: [["TotalActual", `Budget!$C$${n + 1}`]],
  });
}

function complexModel() {
  const regions = ["North", "South", "East", "West", "Central"];
  const q = [[120, 135, 150, 170], [90, 95, 110, 105], [200, 210, 190, 230], [60, 75, 80, 95], [140, 150, 165, 180]];
  const rows = [
    [{ v: "FY2026 Regional Revenue Model (AED k)", s: S.header }, null, null, null, null, null, null],
    [{ v: "Region", s: S.header }, { v: "Q1", s: S.header }, { v: "Q2", s: S.header }, { v: "Q3", s: S.header }, { v: "Q4", s: S.header }, { v: "Total", s: S.header }, { v: "Growth", s: S.header }, { v: "Sorted totals", s: S.header }, { v: "LET margin", s: S.header }],
  ];
  const totals = q.map((r) => r.reduce((a, b) => a + b, 0));
  const sorted = [...totals].sort((a, b) => b - a);
  regions.forEach((name, i) => {
    const r = i + 3;
    rows.push([
      name, ...q[i].map((v) => ({ v, s: S.int })),
      { f: `SUM(B${r}:E${r})`, v: totals[i], s: S.int },
      { f: `IFERROR(E${r}/B${r}-1,0)`, v: +(q[i][3] / q[i][0] - 1).toFixed(6), s: S.pct },
      i === 0 ? { f: "_xlfn._xlws.SORT(F3:F7,1,-1)", t: "array", ref: "H3:H7", cm: 1, v: sorted[0] } : { v: sorted[i] },
      { f: `_xlfn.LET(_xlpm.rev,F${r},_xlpm.cost,F${r}*0.62,(_xlpm.rev-_xlpm.cost)/_xlpm.rev)`, v: 0.38, s: S.pct },
    ]);
  });
  rows.push([{ v: "Total", s: S.header }, ...[0, 1, 2, 3].map((k) => ({ f: `SUM(${colName(k + 1)}3:${colName(k + 1)}7)`, v: q.reduce((s, r) => s + r[k], 0), s: S.int })), { f: "SUM(F3:F7)", v: totals.reduce((a, b) => a + b, 0), s: S.int }]);
  rows.push(["Top region (LAMBDA)", { f: "_xlfn.LAMBDA(_xlpm.x,INDEX(A3:A7,MATCH(MAX(_xlpm.x),_xlpm.x,0)))(F3:F7)", v: regions[totals.indexOf(Math.max(...totals))] }]);
  rows.push([{ v: "Notes: merged header row, conditional formatting on growth, embedded clustered bar chart, dynamic-array SORT, LET/LAMBDA.", s: S.note }]);
  const assumptions = [
    [{ v: "Assumption", s: S.header }, { v: "Value", s: S.header }, { v: "Comment", s: S.header }],
    ["Cost ratio", { v: 0.62, s: S.pct }, { v: "Blended COGS across regions; review quarterly with finance.", s: S.boxed }],
    ["FX AED/USD", 3.6725, { v: "Pegged", s: S.boxed }],
    ["Start date", { v: 46023, s: S.date }, { v: "2026-01-01 serial", s: S.boxed }],
    ["Scenario", "Base", { v: "Data validation list: Base, Upside, Downside", s: S.boxed }],
  ];
  const chart = barChart({ title: "Total revenue by region", seriesName: "Total", catRef: "Model!$A$3:$A$7", valRef: "Model!$F$3:$F$7", cats: regions, vals: totals });
  return buildXlsx({
    title: "Complex Model",
    dynamicArrays: true,
    sheets: [
      { name: "Model", rows, merges: ["A1:I1"], cf: [{ sqref: "G3:G7", op: "lessThan", formula: "0", dxf: 0 }, { sqref: "G3:G7", op: "greaterThan", formula: "0.2", dxf: 1 }], cols: [[1, 1, 22], [2, 9, 12]], freeze: 2, selected: true, chart: { anchor: [10, 1, 18, 18], xml: chart } },
      { name: "Assumptions", rows: assumptions, cols: [[1, 1, 16], [2, 2, 12], [3, 3, 48]], dv: { sqref: "B5", list: '"Base,Upside,Downside"' } },
      { name: "Empty", rows: [] },
    ],
    definedNames: [["CostRatio", "Assumptions!$B$2"], ["_xlnm.Print_Area", "Model!$A$1:$I$11"]],
  });
}

function arabicSheet() {
  const rows = [
    [{ v: "البند", s: S.header }, { v: "Item", s: S.header }, { v: "المبلغ (درهم)", s: S.header }, { v: "ملاحظات", s: S.header }],
    [{ v: "الإيجار", s: S.arabic }, "Rent", { v: 6500, s: S.money }, { v: "يدفع شهرياً — paid monthly", s: S.arabic }],
    [{ v: "البقالة", s: S.arabic }, "Groceries", { v: 1800, s: S.money }, { v: "كارفور و Spinneys", s: S.arabic }],
    [{ v: "المواصلات", s: S.arabic }, "Transport", { v: 900, s: S.money }, { v: "مترو دبي + Careem", s: S.arabic }],
    [{ v: "الاشتراكات", s: S.arabic }, "Subscriptions", { v: 320, s: S.money }, { v: "Netflix، OSN+", s: S.arabic }],
    [{ v: "المجموع", s: S.header }, { v: "Total", s: S.header }, { f: "SUM(C2:C5)", v: 9520, s: S.money }, { f: 'IF(C6>9000,"تجاوز الميزانية","ضمن الميزانية")', v: "تجاوز الميزانية", s: S.arabic }],
    [{ v: "الأرقام العربية: ١٢٣٤٥٦٧٨٩٠ — Latin digits: 1234567890", s: S.arabic }],
  ];
  return buildXlsx({
    title: "الميزانية الشهرية — Monthly Budget", lang: "ar-AE",
    sheets: [{ name: "الميزانية", rows, rtl: true, selected: true, cols: [[1, 1, 18], [2, 2, 16], [3, 3, 16], [4, 4, 34]] }, { name: "Summary EN", rows: [["Mixed-direction workbook"], [{ f: "'الميزانية'!C6", v: 9520, s: S.money }]] }],
  });
}

function largeGrid(nRows = 20000) {
  let seed = 0x5eed;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
  const regions = ["North", "South", "East", "West", "Central", "Gulf", "Levant", "Maghreb"];
  const products = ["Pill Pro", "Pill Team", "Pill Hub", "Pill Node", "Sandbox Hours", "Storage TB", "Support Plan"];
  const reps = Array.from({ length: 40 }, (_, i) => `Rep ${String(i + 1).padStart(2, "0")}`);
  const statuses = ["Open", "Won", "Lost", "Pending"];
  const head = ["ID", "Date", "Region", "Product", "Qty", "Unit Price", "Total", "Discount", "Net", "Tax", "Grand Total", "Rep", "Status", "Code", "Score"].map((v) => ({ v, s: S.header }));
  const rows = [head];
  for (let i = 0; i < nRows; i++) {
    const r = i + 2;
    const qty = 1 + Math.floor(rnd() * 50), price = Math.round((10 + rnd() * 990) * 100) / 100, disc = Math.round(rnd() * 30) / 100;
    const total = +(qty * price).toFixed(2), net = +(total * (1 - disc)).toFixed(4), tax = +(net * 0.05).toFixed(4);
    rows.push([
      i + 1, { v: 46023 + (i % 365), s: S.date }, regions[Math.floor(rnd() * regions.length)], products[Math.floor(rnd() * products.length)], qty,
      { v: price, s: S.money }, { f: `E${r}*F${r}`, v: total, s: S.money }, { v: disc, s: S.pct }, { f: `G${r}*(1-H${r})`, v: net, s: S.money },
      { f: `I${r}*0.05`, v: tax, s: S.money }, { f: `I${r}+J${r}`, v: +(net + tax).toFixed(4), s: S.money }, reps[Math.floor(rnd() * reps.length)],
      statuses[Math.floor(rnd() * statuses.length)], `C-${(i * 7919) % 100000}`, Math.round(rnd() * 1000) / 10,
    ]);
  }
  return buildXlsx({ title: "Large Grid", sheets: [{ name: "Data", rows, freeze: 1, selected: true, cols: [[1, 15, 13]] }] });
}

// ---------------------------------------------------------------------------------------------------------- DOCX
function businessMemo() {
  const body = [
    para("Memorandum", { style: "Title" }),
    para([run("To: ", { b: true }), run("Product & Engineering")]),
    para([run("From: ", { b: true }), run("Office Platform Team")]),
    para([run("Subject: ", { b: true }), run("Pill Office qualification plan", { i: true })]),
    para("Summary", { style: "Heading1" }),
    para([run("We are replacing the "), run("Dockerised", { i: true }), run(" editor with a built-in engine. This memo lists the "), run("must-pass", { b: true, color: "C00000" }), run(" criteria and the "), run("timeline", { u: true, color: "2F5496" }), run(".")]),
    para("Criteria", { style: "Heading2" }),
    para("Edited round-trip keeps every untouched part byte-for-byte.", { style: "ListParagraph", num: [1, 0] }),
    para("No external network fetches and no cross-origin isolation headers.", { style: "ListParagraph", num: [1, 0] }),
    para("Arabic and other right-to-left scripts render and survive saving.", { style: "ListParagraph", num: [1, 1] }),
    para("Timeline", { style: "Heading2" }),
    para("Build the corpus and harness.", { style: "ListParagraph", num: [2, 0] }),
    para("Qualify candidate engines in Chromium and WebKit.", { style: "ListParagraph", num: [2, 0] }),
    para("Cut over Phase 1 behind a flag.", { style: "ListParagraph", num: [2, 0] }),
    table([["Phase", "Owner", "Status"], ["PO-0 corpus", "Workhorse", "In progress"], ["PO-1B cutover", "Hive", "Planned"], ["PO-2 per-format", "Hive", "Planned"]], { header: true, widths: [3000, 3000, 3000] }),
    para([run("Specs live in the wiki; see "), hyperlink("rIdLink1", "the deliverable layer page"), run(" and "), hyperlink("rIdLink2", "the OOXML standard"), run(".")]),
    para([run("Regards,"), run(" Office Platform", { b: true })]),
  ].join("");
  return buildDocx({ title: "Business Memo", body, links: ["https://pill.dev/docs/deliverables", "https://www.ecma-international.org/publications-and-standards/standards/ecma-376/"] });
}

function complexContract() {
  const nested = table([["Milestone", "Amount"], ["Signature", "30%"], ["Acceptance", "70%"]], { widths: [2000, 1500] });
  const tracked =
    `<w:p><w:r><w:t xml:space="preserve">The Supplier shall deliver the Services within </w:t></w:r>` +
    `<w:del w:id="101" w:author="Legal Reviewer" w:date="2026-01-01T00:00:00Z"><w:r><w:delText>thirty (30)</w:delText></w:r></w:del>` +
    `<w:ins w:id="102" w:author="Legal Reviewer" w:date="2026-01-01T00:00:00Z"><w:r><w:t>forty-five (45)</w:t></w:r></w:ins>` +
    `<w:r><w:t xml:space="preserve"> days of the Effective Date.</w:t></w:r></w:p>`;
  const commented =
    `<w:p><w:commentRangeStart w:id="0"/><w:r><w:t xml:space="preserve">Liability is capped at the fees paid in the twelve months before the claim.</w:t></w:r><w:commentRangeEnd w:id="0"/>` +
    `<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="0"/></w:r></w:p>`;
  const footnoted = `<w:p><w:r><w:t xml:space="preserve">This Agreement is governed by the laws of the Dubai International Financial Centre</w:t></w:r><w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="1"/></w:r><w:r><w:t>.</w:t></w:r></w:p>`;
  const customStyles =
    `<w:style w:type="paragraph" w:customStyle="1" w:styleId="ClauseHeading"><w:name w:val="Clause Heading"/><w:basedOn w:val="Heading2"/><w:next w:val="ClauseBody"/><w:qFormat/><w:pPr><w:numPr><w:numId w:val="2"/></w:numPr><w:spacing w:before="360"/></w:pPr><w:rPr><w:caps/><w:color w:val="7030A0"/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:customStyle="1" w:styleId="ClauseBody"><w:name w:val="Clause Body"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:ind w:left="720"/><w:jc w:val="both"/></w:pPr></w:style>`;
  const body = [
    para("Master Services Agreement", { style: "Title" }),
    para([run("This Agreement is made between "), run("Pill Technologies OÜ", { b: true }), run(" (the “Customer”) and "), run("Example Supplier FZ-LLC", { b: true }), run(" (the “Supplier”).")]),
    para("Definitions", { style: "ClauseHeading" }),
    para("“Services” means the professional services described in Schedule A.", { style: "ClauseBody" }),
    para("Delivery", { style: "ClauseHeading" }),
    tracked,
    para("Fees", { style: "ClauseHeading" }),
    table([["Item", "Detail"], ["Payment schedule", [nested]], ["Currency", "AED"]], { header: true, widths: [3000, 6000] }),
    para("Liability", { style: "ClauseHeading" }),
    commented,
    para("Governing law", { style: "ClauseHeading" }),
    footnoted,
    para("Schedule A — Brand mark", { style: "Heading2" }),
    `<w:p>${inlineImage("rIdImg1", { cx: 1828800, cy: 914400, id: 10, name: "Logo" })}</w:p>`,
    para([run("Signed for and on behalf of the Customer: ______________________")]),
  ].join("");
  return buildDocx({
    title: "Complex Contract", body, extraStyles: customStyles, images: [LOGO], trackRevisions: true,
    header: para([run("CONFIDENTIAL — Master Services Agreement", { b: true, color: "7F7F7F" })], { style: "Header" }),
    footer: `<w:p><w:pPr><w:pStyle w:val="Footer"/><w:jc w:val="center"/></w:pPr>${run("Page ")}<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`,
    footnotes: ["DIFC Law No. 6 of 2004 (Contract Law), as amended."],
    comments: [[0, "Legal Reviewer", "Confirm the cap with finance before signature."]],
  });
}

function arabicDoc() {
  const ar = { rtl: true, lang: "ar-AE", font: "Arial" };
  const body = [
    para([run("مذكرة داخلية — Internal memo", { ...ar, b: true, sz: 36 })], { bidi: true, jc: "right" }),
    para([run("نقوم باستبدال محرر المستندات الحالي بمحرك مدمج يعمل بدون Docker في ", ar), run("Pill Office", { lang: "ar-AE" }), run(".", ar)], { bidi: true }),
    para([run("يجب أن تحافظ عملية الحفظ على جميع الأجزاء غير المعدلة كما هي تماماً.", ar)], { bidi: true }),
    para([run("Mixed line: the budget is ", {}), run("٩٬٥٢٠ درهم", ar), run(" (AED 9,520) for January.", {})]),
    table([["البند", "Item", "المبلغ"], ["الإيجار", "Rent", "٦٬٥٠٠"], ["البقالة", "Groceries", "١٬٨٠٠"]], { bidi: true, rtl: true, header: true, widths: [3000, 3000, 3000] }),
    para([run("English paragraph after the RTL table keeps left-to-right direction.")]),
  ].join("");
  return buildDocx({ title: "مذكرة عربية — Arabic memo", lang: "ar-AE", body, rtlSection: true });
}

// ---------------------------------------------------------------------------------------------------------- PPTX
const W = 12192000;
function titleSlide(title, subtitle, rtl = false) {
  return { layout: 0, shapes: sp({ id: 2, name: "Title 1", ph: { type: "ctrTitle" }, paras: [apara(title, { rtl })] }) + sp({ id: 3, name: "Subtitle 2", ph: { type: "subTitle", idx: 1 }, paras: [apara(subtitle, { rtl })] }) };
}
function bulletSlide(title, bullets, extra = "", o = {}) {
  return { layout: 1, shapes: sp({ id: 2, name: "Title 1", ph: { type: "title" }, paras: [apara(title, { rtl: o.rtl })] }) + sp({ id: 3, name: "Content Placeholder 2", ph: { idx: 1 }, paras: bullets.map((b) => (typeof b === "string" ? apara(b, { rtl: o.rtl }) : apara(b.t, { lvl: b.lvl, rtl: o.rtl }))) }) + extra, ...o.slide };
}

function pitchDeck() {
  const img = [["rIdImg1", RT.image, "../media/image1.png"]];
  const media = [["ppt/media/image1.png", LOGO]];
  return buildPptx({
    title: "Pitch Deck",
    slides: [
      { ...titleSlide("Pill Office", "Built-in documents, sheets and decks — no Docker"), rels: img, media, shapes: titleSlide("Pill Office", "Built-in documents, sheets and decks — no Docker").shapes + pic({ id: 4, name: "Logo", rid: "rIdImg1", box: [W - 2200000, 300000, 1828800, 914400] }) },
      bulletSlide("The problem", ["Office editing needs a container today", "Heavy, slow to start, and hard on iPad", { t: "Collabora image is ~1 GB", lvl: 1 }]),
      bulletSlide("The approach", ["Canonical OOXML in Rust", "Per-format adapters in the browser", "Byte-for-byte preservation of untouched parts"]),
      { layout: 2, shapes: sp({ id: 2, name: "Title 1", ph: { type: "title" }, paras: [apara("Architecture")] }) +
          sp({ id: 3, name: "Hub", box: [838200, 2000000, 3000000, 1200000], geom: "roundRect", fill: "4F46E5", paras: [apara([{ t: "pill-hub", b: true, color: "FFFFFF" }], { algn: "ctr" })], anchor: "ctr" }) +
          sp({ id: 4, name: "Arrow", box: [3950000, 2450000, 1200000, 300000], geom: "rightArrow", fill: "ED7D31" }) +
          sp({ id: 5, name: "Engine", box: [5250000, 2000000, 3000000, 1200000], geom: "roundRect", fill: "70AD47", paras: [apara([{ t: "Browser engine", b: true, color: "FFFFFF" }], { algn: "ctr" })], anchor: "ctr" }) +
          sp({ id: 6, name: "Caption", box: [838200, 4000000, 7400000, 600000], paras: [apara("Positioned shapes with fills, arrows and centred text.")] }) },
      bulletSlide("Ask", ["Approve PO-1B cutover after qualification", "Retire the Docker runtime"]),
    ],
  });
}

function complexDeck() {
  const chart = barChart({ title: "Revenue by region (AED k)", seriesName: "FY2026", catRef: "Sheet1!$A$2:$A$5", valRef: "Sheet1!$B$2:$B$5", cats: ["North", "South", "East", "West"], vals: [575, 400, 830, 310], embedRid: "rId1" });
  const embedded = packParts(buildXlsx({ title: "Chart data", sheets: [{ name: "Sheet1", rows: [["Region", "FY2026"], ["North", 575], ["South", 400], ["East", 830], ["West", 310]] }] }));
  const sa = smartArtParts(1, ["Corpus", "Harness", "Qualify", "Cut over"]);
  const extraParts = [
    ["ppt/charts/chart1.xml", chart, null, CT.chart],
    ["ppt/charts/_rels/chart1.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${RT.package}" Target="../embeddings/Microsoft_Excel_Worksheet.xlsx"/></Relationships>`],
    ["ppt/embeddings/Microsoft_Excel_Worksheet.xlsx", embedded],
    ...sa.map(([p, b, ct]) => [p, b, null, ct]),
  ];
  return buildPptx({
    title: "Complex Deck",
    extraParts,
    slides: [
      { ...titleSlide("Quarterly business review", "Charts, SmartArt, tables, groups and notes"), notes: "Open with the headline number: AED 2.1M, up 18% year on year." },
      { layout: 2, rels: [["rIdChart1", RT.chart, "../charts/chart1.xml"]], notes: "East leads; West is the growth opportunity.",
        shapes: sp({ id: 2, name: "Title 1", ph: { type: "title" }, paras: [apara("Revenue by region")] }) + chartFrame({ id: 3, name: "Chart 1", box: [838200, 1690688, 10515600, 4486275], rid: "rIdChart1" }) },
      { layout: 2, rels: [["rIdDm", RT.dgmData, "../diagrams/data1.xml"], ["rIdLo", RT.dgmLayout, "../diagrams/layout1.xml"], ["rIdQs", RT.dgmStyle, "../diagrams/quickStyle1.xml"], ["rIdCs", RT.dgmColors, "../diagrams/colors1.xml"], ["rIdDsp", RT.dgmDrawing, "../diagrams/drawing1.xml"]],
        notes: "SmartArt process: the four PO phases.",
        shapes: sp({ id: 2, name: "Title 1", ph: { type: "title" }, paras: [apara("Plan")] }) + smartArtFrame({ id: 3, name: "Diagram 1", box: [838200, 2000000, 10515600, 1500000], rids: ["rIdDm", "rIdLo", "rIdQs", "rIdCs"] }) },
      { layout: 2, notes: "Table and grouped shapes.",
        shapes: sp({ id: 2, name: "Title 1", ph: { type: "title" }, paras: [apara("Scorecard")] }) +
          tableFrame({ id: 3, name: "Table 1", box: [838200, 1700000, 6000000, 1500000], rows: [["Metric", "Target", "Actual"], ["Uptime", "99.9%", "99.95%"], ["p95 open", "< 1.5 s", "1.1 s"], ["Bundle", "< 3 MB", "2.4 MB"]] }) +
          grp({ id: 10, name: "Group 1", box: [7300000, 1700000, 4000000, 2000000], children: [
            sp({ id: 11, name: "Badge A", box: [7300000, 1700000, 1900000, 900000], geom: "ellipse", fill: "4F46E5", paras: [apara([{ t: "Chromium", color: "FFFFFF" }], { algn: "ctr" })], anchor: "ctr" }),
            sp({ id: 12, name: "Badge B", box: [9400000, 1700000, 1900000, 900000], geom: "ellipse", fill: "ED7D31", paras: [apara([{ t: "WebKit", color: "FFFFFF" }], { algn: "ctr" })], anchor: "ctr" }),
            sp({ id: 13, name: "Badge C", box: [8350000, 2800000, 1900000, 900000], geom: "hexagon", fill: "70AD47", paras: [apara([{ t: "Rust", color: "FFFFFF" }], { algn: "ctr" })], anchor: "ctr" }),
          ] }) },
      { ...bulletSlide("Photo", ["Embedded PNG below"], pic({ id: 4, name: "Photo", rid: "rIdImg2", box: [838200, 3200000, 3657600, 2057400] })), rels: [["rIdImg2", RT.image, "../media/image2.png"]], media: [["ppt/media/image2.png", PHOTO]], notes: "Close." },
    ],
  });
}

function arabicDeck() {
  return buildPptx({
    title: "عرض تقديمي — Arabic deck", lang: "ar-AE", rtl: true,
    slides: [
      titleSlide("بيل أوفيس — Pill Office", "مستندات وجداول وعروض مدمجة بدون Docker", true),
      bulletSlide("لماذا؟", ["تحرير المستندات يحتاج حاوية اليوم", "بطيء في البدء وثقيل على iPad", "نريد الحفاظ على كل جزء غير معدل"], "", { rtl: true }),
      { layout: 2, shapes: sp({ id: 2, name: "Title 1", ph: { type: "title" }, paras: [apara("مقارنة — Comparison", { rtl: true })] }) +
          tableFrame({ id: 3, name: "Table 1", box: [838200, 1700000, 10515600, 1500000], rtl: true, rows: [["المحرك", "Engine", "الحجم"], ["محرك أ", "Engine A", "٢٫٤ ميغابايت"], ["محرك ب", "Engine B", "٥٫١ ميغابايت"]] }) +
          sp({ id: 4, name: "Mixed", box: [838200, 3600000, 10515600, 800000], rtl: true, paras: [apara([{ t: "النص المختلط: ", lang: "ar-AE" }, { t: "Chromium + WebKit", lang: "en-US" }, { t: " ← اتجاه من اليمين إلى اليسار", lang: "ar-AE" }], { rtl: true, algn: "r" })] }) },
    ],
  });
}

// ------------------------------------------------------------------------------------------------------- driver
/** The edit each benchmark applies, and the parts it may legitimately rewrite. */
export const FIXTURES = [
  { file: "simple-budget.xlsx", build: simpleBudget, edit: { kind: "xlsx-cell", sheet: 0, ref: "B3", value: 4242 }, notes: "values, SUM/AVERAGE/IF/VLOOKUP, number formats, 2 sheets, defined name" },
  { file: "complex-model.xlsx", build: complexModel, edit: { kind: "xlsx-cell", sheet: 0, ref: "B3", value: 4242 }, notes: "dynamic array SORT + metadata.xml, LET/LAMBDA, merged cells, conditional formatting, data validation, chart drawing, 3 sheets" },
  { file: "arabic-rtl-sheet.xlsx", build: arabicSheet, edit: { kind: "xlsx-cell", sheet: 0, ref: "C3", value: 4242 }, rtl: true, notes: "Arabic + English shared strings, rightToLeft sheet view, Arabic-named sheet, cross-sheet formula" },
  { file: "large-grid.xlsx", build: largeGrid, edit: { kind: "xlsx-cell", sheet: 0, ref: "E2", value: 4242 }, generatedOnly: true, notes: "20,000 rows x 15 cols, 80k formulas" },
  { file: "business-memo.docx", build: businessMemo, edit: { kind: "docx-text", text: "PILL-EDIT-0001" }, notes: "headings, run formatting, bullet + numbered lists, table, external hyperlinks" },
  { file: "complex-contract.docx", build: complexContract, edit: { kind: "docx-text", text: "PILL-EDIT-0001" }, notes: "header/footer + PAGE field, footnotes/endnotes, PNG image, nested table, tracked ins/del, comment, custom numbered styles" },
  { file: "arabic-rtl-doc.docx", build: arabicDoc, edit: { kind: "docx-text", text: "PILL-EDIT-0001" }, rtl: true, notes: "bidi paragraphs + RTL section, bidiVisual table, mixed Arabic/English runs, Arabic-Indic digits" },
  { file: "pitch-deck.pptx", build: pitchDeck, edit: { kind: "pptx-text", slide: 1, text: "PILL-EDIT-0001" }, notes: "5 slides, master + 3 layouts + theme, positioned shapes, PNG image" },
  { file: "complex-deck.pptx", build: complexDeck, edit: { kind: "pptx-text", slide: 1, text: "PILL-EDIT-0001" }, notes: "chart with embedded workbook, SmartArt (5 dgm parts), table, grouped shapes, notes master + 5 notes slides, 2 themes" },
  { file: "arabic-rtl-deck.pptx", build: arabicDeck, edit: { kind: "pptx-text", slide: 1, text: "PILL-EDIT-0001" }, rtl: true, notes: "rtl presentation + master text styles, Arabic bullets, RTL table, mixed-direction runs" },
];

const sha256 = (b) => createHash("sha256").update(b).digest("hex");

export function buildAll({ includeGenerated = true } = {}) {
  const out = [];
  for (const f of FIXTURES) {
    if (f.generatedOnly && !includeGenerated) continue;
    const parts = f.build();
    const bytes = packParts(parts);
    out.push({ ...f, bytes, parts: parts.length, unzippedBytes: parts.reduce((s, [, b]) => s + (typeof b === "string" ? Buffer.byteLength(b) : b.length), 0) });
  }
  return out;
}

// Modes: (none) write the fixtures after verifying the committed manifest; --check verify only, writing nothing;
// --bootstrap write the fixtures AND a new manifest (only when the corpus itself changes, and commit the result).
// Verification compares each whole manifest record (hash, sizes, parts, flags, edit spec, notes) and the fixture set,
// so a stale or edited record fails as surely as a changed byte.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const check = process.argv.includes("--check");
  const bootstrap = process.argv.includes("--bootstrap");
  mkdirSync(OUT, { recursive: true });
  const manifest = { generator: "generate-corpus.mjs", fixtures: [] };
  const built = buildAll();
  let drift = 0;
  for (const f of built) {
    const hash = sha256(f.bytes);
    manifest.fixtures.push({ file: f.file, sha256: hash, bytes: f.bytes.length, unzippedBytes: f.unzippedBytes, parts: f.parts, rtl: !!f.rtl, generatedOnly: !!f.generatedOnly, edit: f.edit, notes: f.notes });
    const path = join(OUT, f.file);
    const onDisk = existsSync(path) ? sha256(readFileSync(path)) : null;
    if (check && onDisk !== null && onDisk !== hash) { drift++; console.error(`DRIFT ${f.file}: on disk ${onDisk} != generated ${hash}`); }
  }
  const manifestPath = join(OUT, "manifest.json");
  if (!bootstrap) {
    if (!existsSync(manifestPath)) { console.error("corpus/manifest.json is missing: run with --bootstrap to create it, then commit it"); process.exit(1); }
    const committed = JSON.parse(readFileSync(manifestPath, "utf8"));
    const byFile = new Map((committed.fixtures || []).map((x) => [x.file, x]));
    for (const m of manifest.fixtures) {
      const c = byFile.get(m.file);
      if (!c) { drift++; console.error(`DRIFT manifest: no record for ${m.file}`); continue; }
      if (JSON.stringify(c) !== JSON.stringify(m)) { drift++; console.error(`DRIFT manifest record ${m.file}:\n  committed ${JSON.stringify(c)}\n  generated ${JSON.stringify(m)}`); }
      byFile.delete(m.file);
    }
    for (const stale of byFile.keys()) { drift++; console.error(`DRIFT manifest: stale record ${stale}`); }
    if (committed.generator !== manifest.generator) { drift++; console.error("DRIFT manifest: generator field"); }
  }
  if (drift) process.exit(1);
  if (!check) for (const f of built) writeFileSync(join(OUT, f.file), f.bytes);
  if (bootstrap) writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  for (const m of manifest.fixtures) console.log(`${check ? "checked" : "wrote"} ${m.file.padEnd(24)} ${String(m.bytes).padStart(9)} B  ${m.parts} parts  ${m.sha256.slice(0, 12)}`);
}
