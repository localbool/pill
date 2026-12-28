// A crash of the module that ships can still be read: it names no functions,
// so its trace has only their numbers, and scripts/symbols.py puts the names
// back from the map. Run by scripts/verify.sh, and by office-wasm's:
//   node tests/trace_smoke.mjs GLUE.js MODULE.wasm MAP EXPORT
// EXPORT takes a document first (inspect_pdf, inspect_document).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const [glue, wasm, map, inspect] = process.argv.slice(2);
const module = new WebAssembly.Module(readFileSync(wasm));
assert.equal(WebAssembly.Module.customSections(module, "name").length, 0, "the module still carries its functions' names");

Error.stackTraceLimit = 50;
const exports = (await import(pathToFileURL(glue).href)).initSync({ module });
let stack = "";
try {
  // A document said to lie past the end of memory: the engine traps reading it.
  exports[inspect](0x7ffffff0, 64);
} catch (e) {
  assert.ok(e instanceof WebAssembly.RuntimeError, String(e));
  stack = e.stack;
}
assert.match(stack, /wasm-function\[\d+\]/, `no numbered frame in: ${stack}`);

const symbols = fileURLToPath(new URL("../scripts/symbols.py", import.meta.url));
const read = execFileSync("python3", ["-I", symbols, "trace", "--map", map], { input: stack, encoding: "utf8" });
assert.doesNotMatch(read, /wasm-function\[/, read);
assert.match(read, new RegExp(`:${inspect}:0x[0-9a-f]+`), read);
assert.match(read, /:pill_(pdf|office)_wasm::api::/, read);
console.log(`crash trace: ${stack.match(/wasm-function\[/g).length} frames named from the map`);
console.log(read.split("\n").slice(0, 6).join("\n"));
