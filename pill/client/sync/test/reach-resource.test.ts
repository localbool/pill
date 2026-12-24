// A resource only so many threads may hold at once has a reach of its own
// (`ReachTarget::Resource` in pill-proto): `reach.set` names it, a resource
// from before reaches reads as everywhere, and the device reads its reach the
// way the record does, a sealed compartment only by naming.

import { test } from "node:test";
import assert from "node:assert/strict";

import { EVERYWHERE, coversThread, reachOf, reachWords, reachingOf, reachingWork, tidy } from "../src/reach.js";
import type { Reach, ReachTarget } from "../src/reach.js";
import type { Row } from "../src/frames.js";

const rows: Record<string, Row> = {
  prj_sealed: { id: "prj_sealed", name: "CBP audit", compartment: "cmp_c" },
  prj_open: { id: "prj_open", name: "Home" },
  cmp_c: { id: "cmp_c", name: "CBP", sealed: true },
  thr_sealed: { id: "thr_sealed", project: "prj_sealed" },
  thr_open: { id: "thr_open", project: "prj_open" },
  thr_out: { id: "thr_out", project: null },
};
const look = { thread: (id: string) => rows[id], project: (id: string) => rows[id], compartment: (id: string) => rows[id] };
/** A resource row with a reach of its own, as the hub sends it. */
const withReach = (row: Row, reach: Reach): Row => ({ ...row, reach: reach as unknown as Row });
const name = { project: (id: string) => String(rows[id]?.name ?? id), compartment: (id: string) => String(rows[id]?.name ?? id) };

test("reach.set names a resource as the hub does: { kind: resource, resource }", () => {
  const target: ReachTarget = { kind: "resource", resource: "res_01M9P8ACC7DKAP48YGQ4ZAX4BF" };
  // The wire form is pill-proto's `ReachTarget::Resource { resource }`, tagged by `kind` in snake_case.
  assert.deepEqual(JSON.parse(JSON.stringify(target)), { kind: "resource", resource: "res_01M9P8ACC7DKAP48YGQ4ZAX4BF" });
  const kinds: ReachTarget["kind"][] = ["account", "place", "connection", "git_account", "channel", "resource"];
  assert.ok(kinds.includes(target.kind));
});

test("a resource from before reaches reads as everywhere; one with a reach keeps it", () => {
  const legacy: Row = { id: "res_gpu", name: "GPU", at_once: 1, holders: [] };
  assert.deepEqual(reachOf(legacy), { ...EVERYWHERE, lines: [], except: [] }, "no `reach` field: everywhere (serde default)");
  assert.equal(reachWords(reachOf(legacy), name), "Everywhere");

  const sealedOnly: Reach = { projects: { kind: "compartments", compartments: ["cmp_c"] }, threads: { kind: "none" } };
  const scoped = withReach(legacy, sealedOnly);
  assert.deepEqual(reachOf(scoped), { ...sealedOnly, lines: [], except: [] });
  assert.equal(reachWords(reachOf(scoped), name), "CBP");

  const some: Reach = { projects: { kind: "only", projects: ["prj_open"] }, threads: { kind: "only", threads: ["thr_out"] }, lines: ["iMessage"] };
  assert.deepEqual(reachOf(withReach(legacy, some)), { ...some, except: [] });
  assert.equal(reachWords(reachOf(withReach(legacy, some)), name), "Home, 1 thread, iMessage");
});

test("a resource's reach covers open work by default, a sealed compartment's only by naming it", () => {
  const legacy = reachOf({ id: "res_gpu" });
  assert.ok(coversThread(legacy, reachingOf(rows.thr_open!, look)), "open project: reached");
  assert.ok(coversThread(legacy, reachingOf(rows.thr_out!, look)), "outside projects: reached");
  assert.ok(!coversThread(legacy, reachingOf(rows.thr_sealed!, look)), "sealed: `all` does not reach in");

  const sealedOnly = reachOf({ reach: { projects: { kind: "compartments", compartments: ["cmp_c"] }, threads: { kind: "none" } } });
  assert.ok(coversThread(sealedOnly, reachingOf(rows.thr_sealed!, look)), "named: reached");
  assert.ok(!coversThread(sealedOnly, reachingOf(rows.thr_open!, look)), "open work is left out");
  assert.ok(!coversThread(sealedOnly, reachingWork(null, look)), "outside projects is left out");
});

test("the reach a resource is set to is tidied as the record keeps it", () => {
  const picked: Reach = { projects: { kind: "compartments", compartments: ["cmp_z", "cmp_c", "cmp_z"] }, threads: { kind: "only", threads: ["thr_b", "thr_a"] }, lines: [], except: [] };
  assert.deepEqual(tidy(picked), {
    projects: { kind: "compartments", compartments: ["cmp_c", "cmp_z"] },
    threads: { kind: "only", threads: ["thr_a", "thr_b"] },
  });
  // As `ReachSheet` sends it for a resource.
  const target: ReachTarget = { kind: "resource", resource: "res_gpu" };
  assert.deepEqual({ target, reach: tidy(picked), force: false }, {
    target: { kind: "resource", resource: "res_gpu" },
    reach: { projects: { kind: "compartments", compartments: ["cmp_c", "cmp_z"] }, threads: { kind: "only", threads: ["thr_a", "thr_b"] } },
    force: false,
  });
});
