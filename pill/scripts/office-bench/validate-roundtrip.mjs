#!/usr/bin/env node
// Edited round-trip validator for OOXML packages.
//
//   validateRoundTrip(beforeBytes, afterBytes, editSpec, { secondPass?: Uint8Array, mode?: "edit"|"noop" })
//
// Checks: ZIP opens; every .xml/.rels part is well-formed; [Content_Types].xml covers every part and names no
// missing part; every internal relationship target exists; no part was dropped; SHA-256 of every part the edit had no
// reason to touch is unchanged (reported as a %); the intended edit is present; RTL markers and formulas survive; and,
// given a second save of `after`, that it is valid with zero drift.
//
// CLI: node validate-roundtrip.mjs before.xlsx after.xlsx '<editSpec json>' [after2.xlsx]  (prints JSON, exit 1 on fail)
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { pathToFileURL } from "node:url";
import { unzipSync, strFromU8 } from "fflate";
import { XMLValidator } from "fast-xml-parser";
import { DOMParser } from "@xmldom/xmldom";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const isXml = (n) => /\.(xml|rels|vml)$/i.test(n);

function openZip(bytes) {
  try {
    const files = unzipSync(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
    const parts = new Map();
    for (const [k, v] of Object.entries(files)) if (!k.endsWith("/")) parts.set(k, v);
    return { ok: true, parts };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}

const dom = (s) => new DOMParser({ onError: () => {} }).parseFromString(s, "text/xml");
const text = (parts, name) => (parts.has(name) ? strFromU8(parts.get(name)) : null);
const byLocal = (node, local) => Array.from(node.getElementsByTagName("*")).filter((e) => e.localName === local);

function relsFor(part) {
  const dir = posix.dirname(part);
  return posix.join(dir === "." ? "" : dir, "_rels", posix.basename(part) + ".rels");
}
function resolveTarget(sourcePart, target) {
  if (target.startsWith("/")) return target.slice(1);
  const dir = posix.dirname(sourcePart);
  return posix.normalize(posix.join(dir === "." ? "" : dir, target));
}
/** Relationships of a part: [{ id, type, target, external, resolved }] */
function readRels(parts, sourcePart) {
  const xml = text(parts, relsFor(sourcePart));
  if (!xml) return [];
  return byLocal(dom(xml), "Relationship").map((r) => {
    const external = r.getAttribute("TargetMode") === "External";
    const target = r.getAttribute("Target");
    return { id: r.getAttribute("Id"), type: r.getAttribute("Type"), target, external, resolved: external ? null : resolveTarget(sourcePart, decodeURI(target)) };
  });
}
const sourceOfRels = (relsPath) => {
  const m = relsPath.match(/^(.*?)_rels\/(.+)\.rels$/);
  return m ? m[1] + m[2] : null; // "_rels/.rels" -> "" + "" = "" (package root)
};

function structure(parts) {
  const issues = { malformed: [], missingContentType: [], danglingOverrides: [], brokenRels: [] };
  for (const [name, bytes] of parts) {
    if (!isXml(name)) continue;
    const r = XMLValidator.validate(strFromU8(bytes), { allowBooleanAttributes: false });
    if (r !== true) issues.malformed.push({ part: name, error: `${r.err.code} line ${r.err.line}: ${r.err.msg}` });
  }
  const ctXml = text(parts, "[Content_Types].xml");
  if (!ctXml) issues.missingContentType.push("[Content_Types].xml absent");
  else {
    const doc = dom(ctXml);
    const defaults = new Set(byLocal(doc, "Default").map((d) => d.getAttribute("Extension").toLowerCase()));
    const overrides = new Set(byLocal(doc, "Override").map((o) => o.getAttribute("PartName").replace(/^\//, "")));
    for (const o of overrides) if (!parts.has(o) && !parts.has(decodeURI(o))) issues.danglingOverrides.push(o);
    for (const name of parts.keys()) {
      if (name === "[Content_Types].xml") continue;
      // Not posix.extname: it gives "" for "_rels/.rels" (a dot file), whose extension is "rels".
      const base = posix.basename(name);
      const ext = base.includes(".") ? base.slice(base.lastIndexOf(".") + 1).toLowerCase() : "";
      if (!overrides.has(name) && !defaults.has(ext)) issues.missingContentType.push(name);
    }
  }
  for (const name of parts.keys()) {
    if (!name.endsWith(".rels")) continue;
    const src = sourceOfRels(name);
    if (src === null) continue;
    if (src !== "" && !parts.has(src)) issues.brokenRels.push({ rels: name, error: "source part missing" });
    for (const r of readRels(parts, src)) if (!r.external && !parts.has(r.resolved)) issues.brokenRels.push({ rels: name, id: r.id, target: r.target });
  }
  return issues;
}

// ------------------------------------------------------------------------------------------------- format probes
function mainPart(parts) {
  const off = readRels(parts, "").find((r) => r.type.endsWith("/officeDocument"));
  return off?.resolved ?? null;
}
function xlsxSheetPart(parts, sheetIndex) {
  const wb = mainPart(parts);
  const sheets = byLocal(dom(text(parts, wb)), "sheet");
  const s = sheets[sheetIndex];
  if (!s) return null;
  const rid = s.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id") || s.getAttribute("r:id");
  return readRels(parts, wb).find((r) => r.id === rid)?.resolved ?? null;
}
function xlsxCellValue(parts, sheetIndex, ref) {
  const sp = xlsxSheetPart(parts, sheetIndex);
  if (!sp) return { error: "sheet not found" };
  const cell = byLocal(dom(text(parts, sp)), "c").find((c) => c.getAttribute("r") === ref);
  if (!cell) return { part: sp, value: null };
  const t = cell.getAttribute("t");
  const v = byLocal(cell, "v")[0]?.textContent ?? null;
  const f = byLocal(cell, "f")[0]?.textContent ?? null;
  if (t === "s" && v !== null) {
    const sst = byLocal(dom(text(parts, "xl/sharedStrings.xml") || "<sst/>"), "si")[Number(v)];
    return { part: sp, value: sst ? byLocal(sst, "t").map((x) => x.textContent).join("") : null, formula: f };
  }
  if (t === "inlineStr") return { part: sp, value: byLocal(cell, "t").map((x) => x.textContent).join(""), formula: f };
  return { part: sp, value: v, formula: f };
}
function docxText(parts) {
  const main = mainPart(parts);
  return { part: main, text: byLocal(dom(text(parts, main)), "t").map((t) => t.textContent).join("") };
}
function pptxSlidePart(parts, slideNo) {
  const pres = mainPart(parts);
  const ids = byLocal(dom(text(parts, pres)), "sldId");
  const s = ids[slideNo - 1];
  if (!s) return null;
  const rid = s.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id") || s.getAttribute("r:id");
  return readRels(parts, pres).find((r) => r.id === rid)?.resolved ?? null;
}
function pptxSlideText(parts, slideNo) {
  const sp = pptxSlidePart(parts, slideNo);
  if (!sp) return { error: "slide not found" };
  return { part: sp, text: byLocal(dom(text(parts, sp)), "t").map((t) => t.textContent).join("") };
}

const count = (parts, re) => {
  let n = 0;
  for (const [name, b] of parts) if (isXml(name)) n += (strFromU8(b).match(re) || []).length;
  return n;
};
/**
 * Whether two XML parts differ only in cached computed values: a cell's <v> under a formula (<f>), or a chart
 * cache point's <c:v>. An edited input legitimately refreshes those in dependent sheets and charts.
 */
function sameButCachedValues(a, b) {
  const norm = (u8) => strFromU8(u8)
    .replace(/(<(?:\w+:)?f\b[^>]*(?:\/>|>[^<]*<\/(?:\w+:)?f>))\s*<(?:\w+:)?v>[^<]*<\/(?:\w+:)?v>/g, "$1<v/>")
    .replace(/<c:pt idx="(\d+)">\s*<c:v>[^<]*<\/c:v>/g, '<c:pt idx="$1"><c:v/>');
  return norm(a) === norm(b);
}

function firstDiff(a, b) {
  const x = strFromU8(a), y = strFromU8(b);
  let i = 0;
  while (i < x.length && i < y.length && x[i] === y[i]) i++;
  return { at: i, before: x.slice(Math.max(0, i - 60), i + 100), after: y.slice(Math.max(0, i - 60), i + 100), sizes: [x.length, y.length] };
}

const RTL_MARKERS = /rightToLeft="(1|true)"|<w:bidi\/>|<w:bidi w:val="(1|true|on)"\/>|<w:rtl\/>|\brtl="(1|true)"|<w:bidiVisual\/>/g;
// Cell formulas (<f> in SpreadsheetML's default namespace) and chart series references (<c:f>), counted apart: a
// dropped chart takes its <c:f> refs with it, which says nothing about the cell formulas.
const CELL_FORMULA = /<f[\s>]/g;
const CHART_REF = /<c:f>/g;

/** Parts an edit may legitimately rewrite (everything else must be byte-identical). */
function allowedChanges(kind, before, edit, mode) {
  const meta = ["docProps/core.xml", "docProps/app.xml"];
  if (mode === "noop") return new Set(meta);
  if (edit.kind === "xlsx-cell") return new Set([...meta, xlsxSheetPart(before, edit.sheet), "xl/sharedStrings.xml", "xl/calcChain.xml", "xl/workbook.xml", "[Content_Types].xml", "xl/_rels/workbook.xml.rels"]);
  if (edit.kind === "docx-text") return new Set([...meta, mainPart(before), "word/settings.xml"]);
  if (edit.kind === "pptx-text") return new Set([...meta, pptxSlidePart(before, edit.slide)]);
  return new Set(meta);
}

function verifyEdit(after, edit) {
  if (edit.kind === "xlsx-cell") {
    const got = xlsxCellValue(after, edit.sheet, edit.ref);
    return { ok: got.value !== null && Number(got.value) === Number(edit.value), detail: got };
  }
  if (edit.kind === "docx-text") {
    const got = docxText(after);
    return { ok: got.text.includes(edit.text), detail: { part: got.part } };
  }
  if (edit.kind === "pptx-text") {
    const got = pptxSlideText(after, edit.slide);
    return { ok: !!got.text && got.text.includes(edit.text), detail: { part: got.part } };
  }
  return { ok: false, detail: { error: `unknown edit kind ${edit.kind}` } };
}

/**
 * @param {Uint8Array} beforeBytes  original fixture
 * @param {Uint8Array} afterBytes   engine output
 * @param {object} edit             fixture edit spec (manifest.json)
 * @param {{ mode?: "edit"|"noop", secondPass?: Uint8Array }} opts
 */
export function validateRoundTrip(beforeBytes, afterBytes, edit, opts = {}) {
  const mode = opts.mode || "edit";
  const b = openZip(beforeBytes);
  const a = openZip(afterBytes);
  const report = { mode, pass: false, zipValid: a.ok, failures: [] };
  if (!b.ok) throw new Error(`before is not a ZIP: ${b.error}`);
  if (!a.ok) { report.failures.push(`after is not a ZIP: ${a.error}`); return report; }
  const before = b.parts, after = a.parts;

  const st = structure(after);
  report.structure = { malformedXml: st.malformed, missingContentType: st.missingContentType, danglingOverrides: st.danglingOverrides, brokenRels: st.brokenRels };
  if (st.malformed.length) report.failures.push(`${st.malformed.length} malformed XML part(s)`);
  if (st.missingContentType.length) report.failures.push(`${st.missingContentType.length} part(s) without a content type`);
  if (st.danglingOverrides.length) report.failures.push(`${st.danglingOverrides.length} content-type override(s) for missing parts`);
  if (st.brokenRels.length) report.failures.push(`${st.brokenRels.length} broken relationship target(s)`);

  const dropped = [...before.keys()].filter((k) => !after.has(k));
  const added = [...after.keys()].filter((k) => !before.has(k));
  report.dropped = dropped;
  report.added = added;
  if (dropped.length) report.failures.push(`${dropped.length} part(s) dropped: ${dropped.slice(0, 6).join(", ")}${dropped.length > 6 ? "…" : ""}`);

  const allowed = allowedChanges(null, before, edit, mode);
  const eligible = [...before.keys()].filter((k) => !allowed.has(k));
  const changed = [], identical = [], recalculated = [];
  for (const k of eligible) {
    if (!after.has(k)) continue; // counted as dropped
    if (sha(before.get(k)) === sha(after.get(k))) identical.push(k);
    else if (mode === "edit" && edit.kind === "xlsx-cell" && sameButCachedValues(before.get(k), after.get(k))) recalculated.push(k);
    else changed.push(k);
  }
  const allChanged = [...before.keys()].filter((k) => after.has(k) && sha(before.get(k)) !== sha(after.get(k)));
  report.preservation = {
    untouchedEligible: eligible.length,
    byteIdentical: identical.length,
    pct: eligible.length ? +((100 * identical.length) / eligible.length).toFixed(1) : 100,
    unexpectedlyChanged: changed,
    /** parts whose only difference is cached results (<v>, <c:v>) of formulas/charts that depend on the edited cell */
    recalculated,
    allChanged,
    allowedToChange: [...allowed].filter(Boolean),
  };
  if (changed.length || dropped.some((d) => !allowed.has(d))) report.failures.push(`${changed.length} untouched part(s) rewritten`);
  // Where each rewritten part first differs, so a report can say what the engine changed.
  report.preservation.firstDiff = Object.fromEntries(changed.slice(0, 4).map((k) => [k, firstDiff(before.get(k), after.get(k))]));

  if (mode === "edit") {
    report.edit = verifyEdit(after, edit);
    if (!report.edit.ok) report.failures.push("intended edit not found");
  }
  const rtlBefore = count(before, RTL_MARKERS), rtlAfter = count(after, RTL_MARKERS);
  report.rtlMarkers = { before: rtlBefore, after: rtlAfter, kept: rtlAfter >= rtlBefore };
  if (!report.rtlMarkers.kept) report.failures.push(`RTL markers lost (${rtlBefore} -> ${rtlAfter})`);
  if (edit.kind === "xlsx-cell") {
    const cells = { before: count(before, CELL_FORMULA), after: count(after, CELL_FORMULA) };
    const chartRefs = { before: count(before, CHART_REF), after: count(after, CHART_REF) };
    report.formulas = { cells, chartRefs, kept: cells.after >= cells.before && chartRefs.after >= chartRefs.before };
    if (cells.after < cells.before) report.failures.push(`cell formulas lost (${cells.before} -> ${cells.after})`);
    if (chartRefs.after < chartRefs.before) report.failures.push(`chart series references lost (${chartRefs.before} -> ${chartRefs.after})`);
  }

  if (opts.secondPass) {
    const s = openZip(opts.secondPass);
    if (!s.ok) report.secondPass = { ok: false, error: s.error };
    else {
      const st2 = structure(s.parts);
      const drift = [...new Set([...after.keys(), ...s.parts.keys()])].filter((k) => {
        if (k === "docProps/core.xml" || k === "docProps/app.xml") return false;
        return !s.parts.has(k) || !after.has(k) || sha(after.get(k)) !== sha(s.parts.get(k));
      });
      const valid = !st2.malformed.length && !st2.brokenRels.length && !st2.missingContentType.length;
      report.secondPass = { ok: valid && drift.length === 0, valid, drift };
    }
    if (!report.secondPass.ok) report.failures.push(`second pass: ${report.secondPass.error || (report.secondPass.valid ? `${report.secondPass.drift.length} part(s) drift` : "invalid package")}`);
  }

  report.pass = report.failures.length === 0;
  return report;
}

/** Package facts for one file (used for the corpus self-check). */
export function inspectPackage(bytes) {
  const z = openZip(bytes);
  if (!z.ok) return { zipValid: false, error: z.error };
  const st = structure(z.parts);
  return { zipValid: true, parts: z.parts.size, ...st, rtlMarkers: count(z.parts, RTL_MARKERS), cellFormulas: count(z.parts, CELL_FORMULA), chartRefs: count(z.parts, CHART_REF) };
}

export { xlsxCellValue, docxText, pptxSlideText, openZip };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [beforeP, afterP, spec, after2P] = process.argv.slice(2);
  if (!beforeP || !afterP || !spec) {
    console.error("usage: validate-roundtrip.mjs before after '<editSpec json>|noop' [after2]");
    process.exit(2);
  }
  const noop = spec === "noop";
  const r = validateRoundTrip(readFileSync(beforeP), readFileSync(afterP), noop ? { kind: "noop" } : JSON.parse(spec), { mode: noop ? "noop" : "edit", secondPass: after2P ? readFileSync(after2P) : undefined });
  console.log(JSON.stringify(r, null, 2));
  process.exit(r.pass ? 0 : 1);
}
