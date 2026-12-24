// The WebAssembly engine end to end, as a Worker drives it: inspect → apply →
// inspect → diff on a hand-written PDF, deterministic output, typed refusals
// that survive structuredClone. Run by scripts/verify.sh.
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const require = createRequire(import.meta.url);
const pdf = require(process.argv[2]);

/** A one-page Letter PDF saying `text` in Helvetica, with a correct xref. */
function makePdf(text) {
  const stream = `BT /F1 18 Tf 72 700 Td (${text}) Tj ET`;
  const objs = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 4 0 R>>>>/Contents 5 0 R>>",
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>",
    `<</Length ${stream.length}>>\nstream\n${stream}\nendstream`,
  ];
  let out = "%PDF-1.4\n";
  const at = [];
  objs.forEach((o, i) => {
    at.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const a of at) out += `${String(a).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

console.log("engine", pdf.engine_version());
const base = makePdf("Hello SECRET world");
const info = pdf.inspect_pdf(base);
assert.equal(info.page_count, 1);
assert.equal(info.pages[0].width, 612);
assert.equal(info.pages[0].height, 792);
assert.equal(info.capabilities.level, "editable");
assert.deepEqual(info.annotations, []);

const ops = JSON.stringify({
  date: "2026-12-18T10:00:00Z",
  ops: [
    { op: "highlight", page: 0, rects: [[70, 70, 260, 100]] },
    { op: "note", page: 0, at: [400, 200], contents: "Look here" },
    { op: "insert_blank", at: 1 },
  ],
});
const done = pdf.apply_pdf_ops(base, ops);
assert.ok(done.bytes instanceof Uint8Array && done.bytes.length > base.length);
assert.ok(!(done.bytes.buffer instanceof SharedArrayBuffer));
assert.equal(done.page_count, 2);
assert.equal(done.applied, 3);
// Deterministic but for the trailer's second /ID, new on every save.
const again = pdf.apply_pdf_ops(base, ops);
const noId = (b) => Buffer.from(b).toString("latin1").replace(/\/ID\[[^\]]*\]/g, "/ID[]");
assert.equal(again.bytes.length, done.bytes.length);
assert.equal(noId(again.bytes), noId(done.bytes), "deterministic");

const after = pdf.inspect_pdf(done.bytes);
assert.equal(after.page_count, 2);
const kinds = after.annotations.map((a) => a.subtype).sort();
assert.deepEqual(kinds, ["Highlight", "Text"]);
assert.match(after.annotations[0].id, /^\d+ \d+$/);

const diff = pdf.diff_pdfs(base, done.bytes);
assert.equal(diff.pages_before, 1);
assert.equal(diff.pages_after, 2);
assert.ok(diff.summary.added_pages >= 1, JSON.stringify(diff));

// Redaction: the words are gone from the page's text (diff reads it).
// "Hello " is ~46 pt wide at 18 pt from x 72: the box starts after it.
const redacted = pdf.apply_pdf_ops(base, JSON.stringify([{ op: "redact", areas: [{ page: 0, rects: [[116, 60, 400, 110]] }] }]));
assert.equal(redacted.mode, "rewrite");
const rd = pdf.diff_pdfs(base, redacted.bytes);
assert.ok(rd.changes.some((c) => c.kind === "text" && (c.before ?? "").includes("SECRET")), JSON.stringify(rd));
assert.ok(!Buffer.from(redacted.bytes).includes("SECRET"));

// Refusals are plain objects a Worker can post back.
for (const [bytes, json, code] of [
  [base, "nope", "invalid"],
  [base, JSON.stringify([{ op: "highlight", page: 9, rects: [[0, 0, 9, 9]] }]), "invalid"],
  [new TextEncoder().encode("not a pdf"), "[]", "unreadable"],
]) {
  try {
    pdf.apply_pdf_ops(bytes, json);
    assert.fail(`applied: ${json}`);
  } catch (e) {
    const cloned = structuredClone(e);
    assert.equal(cloned.code, code, JSON.stringify(e));
    assert.equal(typeof cloned.message, "string");
  }
}
// Stamps: drawn in the bundled faces the page fetches beside the module; refused until they are in.
const stamp = JSON.stringify([{ op: "stamp", page: 0, center: [300, 400], width: 150, text: "APPROVED" }]);
if (!pdf.bundled_fonts_ready()) {
  let refused = null;
  try {
    pdf.apply_pdf_ops(base, stamp);
  } catch (e) {
    refused = e;
  }
  assert.ok(refused && typeof refused.code === "string", "a stamp before the faces are in is a typed refusal");
}
const { readFileSync } = await import("node:fs");
const files = pdf.bundled_font_files();
assert.equal(files.length, 20);
for (const f of files) pdf.add_bundled_font(f, readFileSync(`${process.argv[3]}/${f}`));
assert.equal(pdf.bundled_fonts_ready(), true);
const stamped = pdf.inspect_pdf(pdf.apply_pdf_ops(base, stamp).bytes);
assert.deepEqual(stamped.annotations.map((a) => a.subtype), ["Stamp"]);
console.log("node smoke: ok");
