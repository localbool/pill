// A harness by the name a person knows it by (`harnessNames.ts`), on the screens that once showed its id: the @ list, a
// task's Holder list and the board's agent card, and no screen after them.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const code = (rel) => readFileSync(join(SRC, rel), "utf8");

test("the @ list says a model's harness by its name, and sends its id", async () => {
  const T = await load("thread/mentions", {
    "../ui": 'const str = (v) => (typeof v === "string" ? v : v == null ? "" : String(v)); const cap = (n) => n;',
    "./modelHarnesses": 'import { knownHarnessName } from "../harnessNames"; const couldRun = (m) => m.on; const harnessLabel = (h) => knownHarnessName(h) ?? h;',
  });
  const on = ["claude-code", "codex", "codex-security", "muse", "opencode", "hermes"];
  const offered = T.modelCandidates([{ name: "a-model", on }], [], [], () => null);
  assert.deepEqual(offered.map((c) => c.hint), ["Claude", "ChatGPT", "Codex Security", "Muse", "OpenCode", "hermes"]);
  assert.deepEqual(offered.map((c) => c.mention.harness), on);
});

test("the @ list is searched by a harness's id too: @codex and @claude-code still find its models", () => {
  const src = code("thread/Composer.tsx");
  const body = src.match(/const keywordsOf = \(c: Candidate\): string\[\] => (.*);\n/)?.[1];
  assert.ok(body, "keywordsOf");
  const keywordsOf = new Function("c", "str", `return ${body}`);
  const str = (v) => (typeof v === "string" ? v : "");
  assert.deepEqual(keywordsOf({ hint: "ChatGPT", mention: { kind: "model", model: "gpt-6-sol", harness: "codex" } }, str), ["ChatGPT", "gpt-6-sol", "codex"]);
  assert.deepEqual(keywordsOf({ hint: "Sonnet 5.5", mention: { kind: "role", role: "rol_1", name: "Review" } }, str), ["Sonnet 5.5"]);
});

test("a task's Holder list and the board's agent card say a harness by its name", () => {
  const task = code("outcome/Task.tsx");
  assert.match(task, /<span class="pka">\{harnessName\(str\(r\.harness\)\)\}<\/span>/);
  assert.match(task, /`, in \$\{harnessName\(str\(role\(\)!\.harness\)\)\}`/);
  assert.match(code("board/AgentCard.tsx"), /<dt>Harness<\/dt>\s*<dd>\{harnessName\(str\(thread\(\)\?\.harness\)\)\}<\/dd>/);
});

test("no screen draws a harness as the record keeps it", () => {
  // `<b>{str(x.harness)}</b>`, or `aria-label={`… ${str(x.harness)} …`}`: an element's words, or what it is called.
  const drawn = /<(?!Pg\b)[^<>]*>\s*\{str\([^{}]*\bharness\)\}|(?:aria-label|title|label)=\{`[^`]*\$\{str\([^{}`]*\bharness\)\}/;
  for (const bad of ['<dd>{str(thread()?.harness)}</dd>', '<span class="pka">{str(r.harness)}</span>', "aria-label={`Holder, in ${str(role()!.harness)}`}"]) assert.match(bad, drawn);
  const files = readdirSync(SRC, { recursive: true }).filter((f) => f.endsWith(".tsx"));
  assert.ok(files.length > 100, `${files.length} files`);
  assert.deepEqual(files.filter((f) => drawn.test(code(f))), []);
});
