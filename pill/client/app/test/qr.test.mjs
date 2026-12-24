// The pairing code's QR encoder against a reference: every module of each
// matrix matches segno's (see qr-fixtures.json for how they were made), at
// all four ECC levels, the mask picked by penalty, each mask forced, and
// versions forced up to 40. Then the SVG's shape.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as nodeModule from "node:module";

const HERE = dirname(fileURLToPath(import.meta.url));
const fixtures = JSON.parse(readFileSync(join(HERE, "qr-fixtures.json"), "utf8"));

/** src/qr.ts as JS: Node's own type stripping, or the typescript devDependency. */
async function loadQr() {
  const source = readFileSync(resolve(HERE, "../src/qr.ts"), "utf8");
  let js;
  if (typeof nodeModule.stripTypeScriptTypes === "function") {
    js = nodeModule.stripTypeScriptTypes(source);
  } else {
    const ts = (await import("typescript")).default;
    js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
  }
  const file = join(mkdtempSync(join(tmpdir(), "pill-qr-")), "qr.mjs");
  writeFileSync(file, js);
  return import(pathToFileURL(file).href);
}

const { qrMatrix, qrSvg } = await loadQr();
const rows = (m) => m.map((r) => r.map((c) => (c ? "1" : "0")).join(""));

for (const c of fixtures.cases) {
  test(`matches the reference: ${c.name}`, () => {
    const force = c.auto ? {} : { version: c.version, mask: c.mask };
    const got = rows(qrMatrix(c.text, c.ecc, force));
    assert.equal(got.length, c.version * 4 + 17, "version");
    got.forEach((row, y) => assert.equal(row, c.rows[y], `row ${y}`));
  });
}

test("the smallest version and ECC M by default", () => {
  assert.equal(qrMatrix("Hello, world").length, 21);
  const pair = fixtures.cases.find((c) => c.name === "pair M auto");
  assert.deepEqual(rows(qrMatrix(pair.text)), pair.rows);
});

test("text past version 40 is refused", () => {
  assert.throws(() => qrMatrix("x".repeat(3000), "L"), RangeError);
});

test("the SVG: module units, one dark path on a light ground, labelled", () => {
  const text = fixtures.cases.find((c) => c.name === "pair M auto").text;
  const svg = qrSvg(text);
  const size = qrMatrix(text).length + 8;
  assert.match(svg, new RegExp(`viewBox="0 0 ${size} ${size}"`));
  assert.match(svg, /shape-rendering="crispEdges"/);
  assert.match(svg, /role="img" aria-label="Pairing code"/);
  assert.match(svg, new RegExp(`<rect width="${size}" height="${size}" fill="#F4F4F1"/>`));
  assert.equal(svg.match(/<path /g).length, 1);
  assert.match(svg, /<path d="M4 4h7v1h-7z[^"]*" fill="#121311"\/>/, "the top-left finder's first row");
  assert.match(qrSvg(text, { quiet: 2, label: 'Pair "Mac"' }), /viewBox="0 0 (\d+) \1" .*aria-label="Pair &#34;Mac&#34;"/);
});
