// A piece of an Office component's own source, run with no page: the lines from `from` up to `to` (`name` in
// `src/deliverables/office`), compiled as the build does and closed over stand-ins (`env`: what the piece reads and
// writes and does not itself declare); `gives` is what it hands back. `closureOfAll` runs several pieces (`[from, to]`
// each) as one, so they share what they declare. The real lines run, so a test of them says what they do, never only how
// they are written.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const OFFICE = resolve(dirname(fileURLToPath(import.meta.url)), "../src/deliverables/office");

export const closureOf = (name, from, to, env, gives) => closureOfAll(name, [[from, to]], env, gives);

export function closureOfAll(name, pieces, env, gives) {
  const src = readFileSync(resolve(OFFICE, name), "utf8");
  const text = pieces.map(([from, to]) => {
    const a = src.indexOf(from);
    const b = src.indexOf(to, a + from.length);
    if (a < 0 || b < 0) throw new Error(`${name} no longer holds ${a < 0 ? from : to}`);
    return src.slice(a, b);
  });
  const js = ts.transpileModule(text.join("\n"), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
  // `with` keeps the stand-ins live both ways: a variable the piece sets is set on `env`, and one a test sets is read.
  return new Function("env", `with (env) { ${js}\nreturn { ${gives.join(", ")} }; }`)(env);
}
