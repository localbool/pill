// Targeted tests: the corpus is structurally valid and the validator catches each class of round-trip damage.
import { test } from "node:test";
import assert from "node:assert/strict";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { buildAll, FIXTURES } from "../generate-corpus.mjs";
import { validateRoundTrip, inspectPackage } from "../validate-roundtrip.mjs";

const corpus = buildAll({ includeGenerated: false });
const get = (f) => corpus.find((c) => c.file === f);
const rezip = (bytes, mutate) => {
  const files = unzipSync(bytes);
  mutate(files);
  return zipSync(files);
};

test("every fixture is a valid package with content types and intact relationships", () => {
  assert.equal(corpus.length, FIXTURES.length - 1);
  for (const f of corpus) {
    const r = inspectPackage(f.bytes);
    assert.ok(r.zipValid, f.file);
    assert.deepEqual(r.malformed, [], `${f.file} malformed`);
    assert.deepEqual(r.missingContentType, [], `${f.file} content types`);
    assert.deepEqual(r.danglingOverrides, [], `${f.file} overrides`);
    assert.deepEqual(r.brokenRels, [], `${f.file} rels`);
    if (f.rtl) assert.ok(r.rtlMarkers > 0, `${f.file} has RTL markers`);
  }
});

test("generation is deterministic", () => {
  const again = buildAll({ includeGenerated: false });
  for (const f of corpus) assert.deepEqual(again.find((x) => x.file === f.file).bytes, f.bytes, f.file);
});

test("identity round-trip passes at 100% preservation", () => {
  for (const f of corpus) {
    const r = validateRoundTrip(f.bytes, f.bytes, f.edit, { mode: "noop", secondPass: f.bytes });
    assert.ok(r.pass, `${f.file}: ${r.failures.join("; ")}`);
    assert.equal(r.preservation.pct, 100);
  }
});

test("a correct xlsx cell edit passes; untouched parts stay identical", () => {
  const f = get("simple-budget.xlsx");
  const after = rezip(f.bytes, (z) => {
    z["xl/worksheets/sheet1.xml"] = strToU8(strFromU8(z["xl/worksheets/sheet1.xml"]).replace(/<c r="B3" s="2"><v>[^<]*<\/v>/, '<c r="B3" s="2"><v>4242</v>'));
  });
  const r = validateRoundTrip(f.bytes, after, f.edit, { secondPass: after });
  assert.ok(r.pass, r.failures.join("; "));
  assert.equal(r.edit.detail.value, "4242");
  assert.deepEqual(r.preservation.unexpectedlyChanged, []);
});

test("docx and pptx text edits are found", () => {
  const d = get("business-memo.docx");
  const dAfter = rezip(d.bytes, (z) => { z["word/document.xml"] = strToU8(strFromU8(z["word/document.xml"]).replace("Memorandum", "Memorandum PILL-EDIT-0001")); });
  assert.ok(validateRoundTrip(d.bytes, dAfter, d.edit).pass);
  const p = get("pitch-deck.pptx");
  const pAfter = rezip(p.bytes, (z) => { z["ppt/slides/slide1.xml"] = strToU8(strFromU8(z["ppt/slides/slide1.xml"]).replace("<a:t>Pill Office</a:t>", "<a:t>Pill Office PILL-EDIT-0001</a:t>")); });
  assert.ok(validateRoundTrip(p.bytes, pAfter, p.edit).pass);
});

test("missing edit, dropped chart, rewritten theme, malformed XML, broken rel, lost RTL and drift all fail", () => {
  const f = get("complex-model.xlsx");
  assert.match(validateRoundTrip(f.bytes, f.bytes, f.edit).failures.join(), /intended edit not found/);
  const dropped = rezip(f.bytes, (z) => { delete z["xl/charts/chart1.xml"]; });
  const r1 = validateRoundTrip(f.bytes, dropped, f.edit, { mode: "noop" });
  assert.ok(r1.dropped.includes("xl/charts/chart1.xml"));
  assert.ok(r1.structure.brokenRels.length > 0 && r1.structure.danglingOverrides.length > 0);
  const theme = rezip(f.bytes, (z) => { z["xl/theme/theme1.xml"] = strToU8(strFromU8(z["xl/theme/theme1.xml"]).replace("4F46E5", "000000")); });
  assert.deepEqual(validateRoundTrip(f.bytes, theme, f.edit, { mode: "noop" }).preservation.unexpectedlyChanged, ["xl/theme/theme1.xml"]);
  const bad = rezip(f.bytes, (z) => { z["xl/styles.xml"] = strToU8(strFromU8(z["xl/styles.xml"]).replace("</styleSheet>", "")); });
  assert.equal(validateRoundTrip(f.bytes, bad, f.edit, { mode: "noop" }).structure.malformedXml.length, 1);
  const rtl = get("arabic-rtl-sheet.xlsx");
  const lost = rezip(rtl.bytes, (z) => { z["xl/worksheets/sheet1.xml"] = strToU8(strFromU8(z["xl/worksheets/sheet1.xml"]).replace(' rightToLeft="1"', "")); });
  assert.match(validateRoundTrip(rtl.bytes, lost, rtl.edit, { mode: "noop" }).failures.join(), /RTL markers lost/);
  const drift = rezip(f.bytes, (z) => { z["xl/styles.xml"] = strToU8(strFromU8(z["xl/styles.xml"]) + " "); });
  const r2 = validateRoundTrip(f.bytes, f.bytes, f.edit, { mode: "noop", secondPass: drift });
  assert.deepEqual(r2.secondPass.drift, ["xl/styles.xml"]);
  assert.equal(r2.pass, false);
});

test("a dependent sheet whose only change is a refreshed formula result counts as recalculated, not rewritten", () => {
  const f = get("arabic-rtl-sheet.xlsx");
  const after = rezip(f.bytes, (z) => {
    z["xl/worksheets/sheet1.xml"] = strToU8(strFromU8(z["xl/worksheets/sheet1.xml"]).replace(/(<c r="C3"[^>]*>)<v>[^<]*<\/v>/, "$1<v>4242</v>"));
    z["xl/worksheets/sheet2.xml"] = strToU8(strFromU8(z["xl/worksheets/sheet2.xml"]).replace(/(<\/f>)<v>9520<\/v>/, "$1<v>11962</v>"));
  });
  const r = validateRoundTrip(f.bytes, after, f.edit);
  assert.ok(r.pass, r.failures.join("; "));
  assert.deepEqual(r.preservation.recalculated, ["xl/worksheets/sheet2.xml"]);
  // a style change in the same dependent sheet is not a recalculation
  const styled = rezip(after, (z) => { z["xl/worksheets/sheet2.xml"] = strToU8(strFromU8(z["xl/worksheets/sheet2.xml"]).replace(' s="2"', ' s="3"')); });
  assert.deepEqual(validateRoundTrip(f.bytes, styled, f.edit).preservation.unexpectedlyChanged, ["xl/worksheets/sheet2.xml"]);
});

test("a dropped chart is reported as lost chart series references, with the cell formula count kept", () => {
  const f = get("complex-model.xlsx");
  const dropped = rezip(f.bytes, (z) => { delete z["xl/charts/chart1.xml"]; });
  const r = validateRoundTrip(f.bytes, dropped, f.edit, { mode: "noop" });
  assert.deepEqual(r.formulas.chartRefs, { before: 2, after: 0 });
  assert.equal(r.formulas.cells.before, r.formulas.cells.after);
  assert.match(r.failures.join(), /chart series references lost \(2 -> 0\)/);
  assert.doesNotMatch(r.failures.join(), /cell formulas lost/);
});

test("--check runs from a path with a space and fails on a drifted manifest record, not only on bytes", async () => {
  const { mkdtempSync, cpSync, symlinkSync, readFileSync, writeFileSync } = await import("node:fs");
  const { spawnSync } = await import("node:child_process");
  const { tmpdir } = await import("node:os");
  const { join, dirname } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const here = join(dirname(fileURLToPath(import.meta.url)), "..");
  const dir = join(mkdtempSync(join(tmpdir(), "po0 ")), "bench copy");
  for (const p of ["generate-corpus.mjs", "lib", "corpus/manifest.json"]) cpSync(join(here, p), join(dir, p), { recursive: true });
  symlinkSync(join(here, "node_modules"), join(dir, "node_modules"));
  const run = () => spawnSync(process.execPath, [join(dir, "generate-corpus.mjs"), "--check"], { encoding: "utf8" });
  const ok = run();
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /checked simple-budget\.xlsx/);
  const m = JSON.parse(readFileSync(join(dir, "corpus/manifest.json"), "utf8"));
  m.fixtures[0].edit.value = 1;
  writeFileSync(join(dir, "corpus/manifest.json"), JSON.stringify(m, null, 2));
  const bad = run();
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /DRIFT manifest record simple-budget\.xlsx/);
});
