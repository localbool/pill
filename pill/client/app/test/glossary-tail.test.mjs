// The locked glossary's tail outside the Wiki screens: a chip whose entity has no title yet says "Deliverable" for an
// agent page and "Wiki doc" for a wiki entry (never "Page" or "Wiki page"), its wire kind kept; and the demo seeds
// write each doc's first version as "New doc", the way one made in the app reads in its History.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const M = await load("thread/composerModel");
const DEMO = resolve(dirname(fileURLToPath(import.meta.url)), "../demo");
const PAG = "pag_01ARZ3NDEKTSV4RRFFQ69G5FAV";

test("a chip with no title yet: Deliverable and Wiki doc, the wire's kinds kept", () => {
  assert.equal(M.KIND_WORDS.page, "Deliverable");
  assert.equal(M.KIND_WORDS.wiki, "Wiki doc");
  assert.equal(M.KIND_WORDS.item, "Task");
  assert.equal(M.KIND_WORDS.board_post, "Board post");
  assert.ok(!Object.values(M.KIND_WORDS).some((w) => /\bpage\b/i.test(w)), JSON.stringify(M.KIND_WORDS));

  assert.deepEqual(M.refChip("page", PAG, ""), { type: "ref", value: PAG, label: "Deliverable", data: { kind: "page" } });
  assert.deepEqual(M.refChip("wiki", "spec/relay", "  "), { type: "ref", value: "spec/relay", label: "Wiki doc", data: { kind: "wiki" } });
  // A title, once known, wins; a kind with no word falls back to Reference.
  assert.equal(M.refChip("wiki", "spec/relay", "The relay").label, "The relay");
  assert.equal(M.refChip("nope", "x", "").label, "Reference");
});

test("the demo seeds write each doc's first version as New doc, never New page", () => {
  // Whole files, not lines: a call spread over lines, or quoted any way, is read all the same.
  const NEW_PAGE = /change_summary\s*:\s*(["'`])New page\1/;
  const WRITE = /(["'`])wiki\.write\1\s*,\s*\{([\s\S]*?)\}\s*\)/g;
  const summaryOf = (args) => args.match(/change_summary\s*:\s*(["'`])(.*?)\1/)?.[2];
  const firstVersion = (args) => /expected_version\s*:\s*0\b/.test(args);
  const files = readdirSync(DEMO).filter((f) => f.endsWith(".mjs"));
  const writes = files.flatMap((f) => {
    const text = readFileSync(join(DEMO, f), "utf8");
    assert.doesNotMatch(text, NEW_PAGE, `${f}: a change_summary of "New page"`);
    return [...text.matchAll(WRITE)].map((m) => ({ f, args: m[2] }));
  });
  for (const { f, args } of writes) assert.notEqual(summaryOf(args), "New page", `${f}: ${args.trim()}`);
  for (const f of ["seed.mjs", "realistic.mjs"]) {
    const firsts = writes.filter((w) => w.f === f && firstVersion(w.args));
    assert.ok(firsts.length > 0, `${f}: a doc's first version is written`);
    for (const { args } of firsts) assert.equal(summaryOf(args), "New doc", `${f}: ${args.trim()}`);
  }
  // The scan itself: a call over several lines, single-quoted, is still caught.
  const sneaky = `cmd(\n  'wiki.write',\n  {\n    slug: "x",\n    expected_version: 0,\n    change_summary: 'New page'\n  }\n)`;
  assert.match(sneaky, NEW_PAGE);
  const [caught] = [...sneaky.matchAll(WRITE)];
  assert.ok(caught && firstVersion(caught[2]) && summaryOf(caught[2]) === "New page", "a multi-line single-quoted write is read");
});
