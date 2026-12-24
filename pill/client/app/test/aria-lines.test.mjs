// `test/aria-lines.mjs`: Playwright's two readings of an accessibility tree as the same lines, so the WebKit figures
// checks (`ask-figures-shots --webkit`, #29520 N5) read Playwright 1.66's `locator.ariaSnapshot()` as they read the
// engine's tree. No browser: the YAML is as Playwright writes it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { ariaLines, treeLines } from "./aria-lines.mjs";

const CAPTION = "Measured: the relays";

test("the engine's tree: one node a line, two spaces a level, a name quoted", () => {
  const tree = { role: "table", name: CAPTION, children: [{ role: "text", name: CAPTION }, { role: "row", name: "", children: [{ role: "rowheader", name: "Cost" }, { role: "cell" }] }] };
  assert.deepEqual(treeLines(tree), [`table "${CAPTION}"`, `  text "${CAPTION}"`, "  row", '    rowheader "Cost"', "    cell"]);
  assert.deepEqual(treeLines(null), []);
});

test("an ariaSnapshot of the figures' table reads as the engine's lines, the checks' counts kept", () => {
  // Wide: every cell, a note left empty kept as a bare `cell`; a name with `: ` makes Playwright quote the whole key.
  const yaml = [
    `- 'table "${CAPTION}"':`,
    `  - caption: ${JSON.stringify(CAPTION)}`,
    "  - rowgroup:",
    '    - row "EU Hosted Relay (~20 ms RTT) 1.41–1.79× upload · 1.08–1.09× download 3 rounds per size, 100% SHA-256 verified":',
    '      - rowheader "EU Hosted Relay (~20 ms RTT)"',
    '      - cell "1.41–1.79× upload · 1.08–1.09× download"',
    '      - cell "3 rounds per size, 100% SHA-256 verified"',
    '    - row "Cost this month $12,345,678.90":',
    '      - rowheader "Cost this month"',
    '      - cell "$12,345,678.90"',
    "      - cell",
  ].join("\n");
  const t = ariaLines(yaml);
  assert.deepEqual(t.slice(0, 4), [`table "${CAPTION}"`, "  caption", `    text "${CAPTION}"`, "  rowgroup"]);
  assert.equal(t[0], `table "${CAPTION}"`);
  const count = (role) => t.filter((r) => r.trim().split(" ")[0] === role).length;
  assert.equal(count("row"), 2);
  assert.equal(count("rowheader"), 2);
  assert.equal(count("cell"), 4);
  // Named once: the table alone carries the caption as a name, its text node aside.
  assert.equal(t.filter((r) => r.includes(`"${CAPTION}"`) && !r.trim().startsWith("text ")).length, 1);
  assert.equal(t[4], '    row "EU Hosted Relay (~20 ms RTT) 1.41–1.79× upload · 1.08–1.09× download 3 rounds per size, 100% SHA-256 verified"');
  assert.equal(t.at(-1), "      cell");
});

test("text, a node's text beside it, escapes, properties and attributes", () => {
  const yaml = [
    "- list:",
    "  - listitem: plain words",
    '  - listitem "Quote \\"here\\"": "a: b"',
    "  - 'button \"It''s\" [pressed]'",
    "  - link \"Docs\":",
    "    - /url: https://example.com/docs",
    "  - text: \"#1: first\"",
    "  - heading \"Title\" [level=2]",
    "  - img /logo \\d+/",
    "",
  ].join("\n");
  assert.deepEqual(ariaLines(yaml), [
    "list",
    "  listitem",
    '    text "plain words"',
    '  listitem "Quote "here""',
    '    text "a: b"',
    `  button "It's"`,
    '  link "Docs"',
    '  text "#1: first"',
    '  heading "Title"',
    '  img "/logo \\d+/"',
  ]);
});

test("nothing to read reads as no lines", () => {
  assert.deepEqual(ariaLines(""), []);
  assert.deepEqual(ariaLines(undefined), []);
  assert.deepEqual(ariaLines("not yaml at all"), []);
});
