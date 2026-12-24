// The skills and MCP servers the hub keeps, as its core collection holds them (`SyncCollection::Core`) and keys them
// (each by its id): which collection each is in, the key each is kept under, and what a copy saved by a client from
// before them catches up (Settings, Skills read "No skills yet" until it does).

import { test } from "node:test";
import assert from "node:assert/strict";

import { caughtUpFor } from "../src/disk.js";
import { COLLECTIONS, KINDS, collectionOf, keyOf } from "../src/frames.js";

const CORE = ["skill", "mcp_server"];

test("skills and MCP servers are core, and in no other collection", () => {
  for (const kind of CORE) {
    assert.equal(collectionOf(kind), "core", kind);
    assert.equal(KINDS.open.includes(kind) || KINDS.threads.includes(kind), false, kind);
  }
});

test("a skill and an MCP server are kept under their ids", () => {
  assert.equal(keyOf("skill", { id: "skl_1", slug: "clean-copy", name: "clean-copy" }), "skl_1");
  assert.equal(keyOf("mcp_server", { id: "mcp_1", name: "github", host_node: "nod_1" }), "mcp_1");
  // Two skills of one name are two rows.
  assert.notEqual(keyOf("skill", { id: "skl_1", name: "kit" }), keyOf("skill", { id: "skl_2", name: "kit" }));
});

test("a copy saved before skills and MCP servers were held catches up core, and keeps open and threads", () => {
  const now = Object.fromEntries(COLLECTIONS.map((c) => [c, KINDS[c].join(",")]));
  const have = { core: 70, open: 71, threads: 72 };
  const before = { ...now, core: KINDS.core.filter((k) => !CORE.includes(k)).join(",") };
  assert.deepEqual(caughtUpFor({ ...have, held: before }), { core: 0, open: 71, threads: 72 });
  assert.deepEqual(caughtUpFor({ ...have, held: now }), have);
});
