// Integrations' rows, as the hub's collections hold them (`SyncCollection::Core` and `::Open`) and keys them
// (`pill_proto::integrations`): which collection each is in, the key each is kept under, and what a copy saved by a
// client from before them catches up.

import { test } from "node:test";
import assert from "node:assert/strict";

import { caughtUpFor } from "../src/disk.js";
import { COLLECTIONS, KINDS, collectionOf, keyOf } from "../src/frames.js";

const CORE = ["integration_connection", "integration_profile", "integration_access", "integration_thread_grant"];
const OPEN = ["integration_access_request"];

test("an integration's connection, profiles, access and grants are core; its access requests are open", () => {
  for (const kind of CORE) {
    assert.equal(collectionOf(kind), "core", kind);
    assert.equal(KINDS.open.includes(kind) || KINDS.threads.includes(kind), false, kind);
  }
  for (const kind of OPEN) {
    assert.equal(collectionOf(kind), "open", kind);
    assert.equal(KINDS.core.includes(kind) || KINDS.threads.includes(kind), false, kind);
  }
});

test("an integration's rows are kept under the keys the hub gives them", () => {
  // Each by its id, but a place's access.
  assert.equal(keyOf("integration_connection", { id: "icn_1", integration_id: "github" }), "icn_1");
  assert.equal(keyOf("integration_profile", { id: "ipr_1", integration_id: "github", name: "Work" }), "ipr_1");
  assert.equal(keyOf("integration_thread_grant", { id: "igr_1", thread: "thr_1", place: { kind: "home" }, integration_id: "github" }), "igr_1");
  assert.equal(keyOf("integration_access_request", { id: "irq_1", thread: "thr_1", place: { kind: "project", project: "prj_1" } }), "irq_1");
  // A place's access, as `integration_access_key`: the project's id, or `home`, then the integration's id.
  assert.equal(keyOf("integration_access", { place: { kind: "project", project: "prj_1" }, integration_id: "github", all_profiles: true }), "prj_1/github");
  assert.equal(keyOf("integration_access", { place: { kind: "home" }, integration_id: "aws", all_profiles: false }), "home/aws");
  // The same integration in two places is two rows.
  assert.notEqual(
    keyOf("integration_access", { place: { kind: "project", project: "prj_1" }, integration_id: "github" }),
    keyOf("integration_access", { place: { kind: "project", project: "prj_2" }, integration_id: "github" }),
  );
});

test("a copy saved before integrations were held catches up core and open, and keeps its threads", () => {
  const now = Object.fromEntries(COLLECTIONS.map((c) => [c, KINDS[c].join(",")]));
  const have = { core: 70, open: 71, threads: 72 };
  const before = {
    ...now,
    core: KINDS.core.filter((k) => !CORE.includes(k)).join(","),
    open: KINDS.open.filter((k) => !OPEN.includes(k)).join(","),
  };
  assert.deepEqual(caughtUpFor({ ...have, held: before }), { core: 0, open: 0, threads: 72 });
  assert.deepEqual(caughtUpFor({ ...have, held: now }), have);
});
