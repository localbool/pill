// The composer's prompt snippets (C12) and drafts not sent (C13), as a client holds them.

import assert from "node:assert/strict";
import { test } from "node:test";
import { COLLECTIONS, KINDS, collectionOf, heldKind, keyOf } from "../src/frames.js";

test("snippets are held with core, and drafts with what is open, each once and under its own id", () => {
  assert.equal(collectionOf("snippet"), "core");
  assert.equal(collectionOf("composer_draft"), "open", "never with the threads, which a working set cuts");
  for (const kind of ["snippet", "composer_draft"]) {
    assert.equal(COLLECTIONS.flatMap((c) => KINDS[c]).filter((k) => k === kind).length, 1, kind);
    assert.equal(heldKind(kind), kind);
  }
  assert.equal(keyOf("snippet", { id: "snp_1", project: "prj_1", slug: "weekly" }), "snp_1");
  for (const target of ["thr_1", "new:home", "new:prj_1"]) {
    assert.equal(keyOf("composer_draft", { id: `mem_1:${target}`, member: "mem_1", target }), `mem_1:${target}`);
  }
});
