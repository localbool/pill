// A dialog and what it holds are made together: `Show` round the dialog, never inside it on what opens it. ui-sdk (from
// 0.1.0-beta.26) shows such a dialog twice as it opens, the second inside the first, and counting how deep it sits never
// ends: its frame alone is drawn. In the app, opened again: dialog-reopen.test.mjs.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
/** Each dialog or popover whose first child is a `Show` on the very words of its `open`. */
const inside = (code) => [...code.matchAll(/<(\w*(?:Dialog|Popover|Menu))\s[^\n]*?\bopen=\{([^\n]*?)\}[^<]*<Show when=\{([^\n]*?)\}>/g)].filter((m) => m[2] === m[3]).map((m) => `<${m[1]} open={${m[2]}}>`);

test("the check knows the shape", () => {
  assert.deepEqual(inside(`<Dialog open={open()} onOpenChange={(o: boolean) => !o && shut()}>\n  <Show when={open()}>\n    <p />`), ["<Dialog open={open()}>"]);
  assert.deepEqual(inside(`<AlertDialog open={props.open}>\n  <Show when={props.open}>`), ["<AlertDialog open={props.open}>"]);
  assert.deepEqual(inside(`<Show when={open()}>\n  <Dialog open={open()}>\n    <Show when={flow()}>`), []);
});

test("no dialog brings its content by the signal that opens it", () => {
  const files = readdirSync(SRC, { recursive: true }).map(String).filter((f) => f.endsWith(".tsx"));
  assert.ok(files.length > 100, `${files.length} files`);
  assert.deepEqual(files.flatMap((f) => inside(readFileSync(join(SRC, f), "utf8")).map((d) => `${f}: ${d}`)), []);
});
