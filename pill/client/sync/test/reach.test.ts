// The device reads a reach as the record does: a sealed compartment only by
// naming, `except` always out, a thread as itself and as its root.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { EVERYWHERE, NOWHERE, ROOT_DEPTH, blocker, covers, coversThread, isEverywhere, reachOf, reachWords, reachingOf, reachingWork, tidy } from "../src/reach.js";
import type { Reach } from "../src/reach.js";
import type { Row } from "../src/frames.js";
import { PILL } from "./hub.js";

const rows: Record<string, Row> = {
  prj_a: { id: "prj_a", name: "CBP audit", compartment: "cmp_c" },
  prj_b: { id: "prj_b", name: "Home" },
  cmp_c: { id: "cmp_c", name: "CBP", sealed: true },
  thr_root: { id: "thr_root", project: "prj_a" },
  thr_help: { id: "thr_help", project: null, parent: { thread: "thr_root", as: "helper" } },
  thr_out: { id: "thr_out", project: null, reply_on: { channel: "iMessage", address: "x" } },
};
const look = { thread: (id: string) => rows[id], project: (id: string) => rows[id], compartment: (id: string) => rows[id] };

test("everywhere reaches every project and thread but a sealed compartment", () => {
  assert.deepEqual(reachOf({}), { ...EVERYWHERE, lines: [], except: [] }, "left out, everywhere");
  assert.ok(isEverywhere(reachOf(undefined)));
  assert.ok(covers(EVERYWHERE, reachingWork("prj_b", look).own));
  assert.ok(covers(EVERYWHERE, reachingWork(null, look).own));
  assert.ok(!covers(EVERYWHERE, reachingWork("prj_a", look).own), "sealed: `All` does not reach in");
  const named: Reach = { projects: { kind: "compartments", compartments: ["cmp_c"] }, threads: { kind: "none" } };
  assert.ok(covers(named, reachingWork("prj_a", look).own));
  assert.ok(!covers(named, reachingWork("prj_b", look).own));
  const but: Reach = { ...named, except: ["prj_a"] };
  assert.ok(!covers(but, reachingWork("prj_a", look).own), "`except` always wins");
  assert.ok(!covers(NOWHERE, reachingWork(null, look).own));
});

test("a helper is reached only when its root is", () => {
  const helper = reachingOf(rows.thr_help!, look);
  assert.equal(helper.root.project, "prj_a");
  assert.equal(helper.own.root, "thr_root");
  assert.equal(helper.own.project, "prj_a", "outside projects, it is its root's work");
  assert.ok(!coversThread(EVERYWHERE, helper), "its root is sealed off");
  const named: Reach = { projects: { kind: "compartments", compartments: ["cmp_c"] }, threads: { kind: "all_outside" } };
  assert.ok(coversThread(named, helper));
  // A line reaches threads that reply on it, never into a sealed compartment.
  const line: Reach = { projects: { kind: "none" }, threads: { kind: "none" }, lines: ["iMessage"] };
  assert.ok(coversThread(line, reachingOf(rows.thr_out!, look)));
  assert.ok(!coversThread(line, helper));
});

test("who uses it, in words, and the reach as the record keeps it", () => {
  const name = { project: (id: string) => String(rows[id]?.name ?? id), compartment: (id: string) => String(rows[id]?.name ?? id) };
  assert.equal(reachWords(EVERYWHERE, name), "Everywhere");
  assert.equal(reachWords(NOWHERE, name), "Nowhere");
  assert.equal(reachWords({ projects: { kind: "compartments", compartments: ["cmp_c"] }, threads: { kind: "none" } }, name), "CBP");
  assert.equal(reachWords({ projects: { kind: "only", projects: ["prj_a", "prj_b"] }, threads: { kind: "all_outside" } }, name), "2 projects, outside projects");
  assert.equal(reachWords({ projects: { kind: "all" }, threads: { kind: "none" }, except: ["prj_b"] }, name), "All projects but Home");
  assert.deepEqual(tidy({ projects: { kind: "only", projects: ["prj_b", "prj_a", "prj_b"] }, threads: { kind: "none" }, lines: [] }), {
    projects: { kind: "only", projects: ["prj_a", "prj_b"] },
    threads: { kind: "none" },
  });
});

test("every parent between a thread and its root is a side, read as the record reads it", () => {
  // The same file `pill-proto`'s rows.rs reads: the device and the record read a chain the same way.
  const file = JSON.parse(readFileSync(resolve(PILL, "crates/proto/fixtures/reach-parity.json"), "utf8")) as {
    threads: Row[];
    projects: Row[];
    compartments: Row[];
    cases: { why: string; thread: string; reach: Row; covers: boolean; own: string | null; blocker: string | null }[];
  };
  const byId = new Map<string, Row>([...file.threads, ...file.projects, ...file.compartments].map((r) => [String(r.id), r]));
  const parity = { thread: (id: string) => byId.get(id), project: (id: string) => byId.get(id), compartment: (id: string) => byId.get(id) };
  assert.ok(file.cases.length >= 8);
  for (const c of file.cases) {
    const reaching = reachingOf(byId.get(c.thread)!, parity);
    assert.equal(coversThread(reachOf({ reach: c.reach }), reaching), c.covers, c.why);
    assert.equal(reaching.own.project, c.own, `${c.why}: own`);
    const sealed = [reaching.own, ...reaching.between, reaching.root].some((side) => side.sealed);
    assert.equal(sealed ? blocker(reaching).compartment : null, c.blocker, `${c.why}: blocker`);
  }
});

test("a missing parent, or a chain past ROOT_DEPTH, fails closed as the record does", () => {
  const id = (n: number) => `thr_01ARZ3NDEKTSV4RRFF${String(n).padStart(8, "0")}`;
  const chain = (len: number): Map<string, Row> =>
    new Map(
      Array.from({ length: len }, (_, n): [string, Row] => [
        id(n),
        { id: id(n), project: n === 0 ? "prj_b" : null, ...(n > 0 ? { parent: { thread: id(n - 1), as: "helper" } } : {}) },
      ]),
    );
  const lookIn = (threads: Map<string, Row>) => ({ ...look, thread: (t: string) => threads.get(t) });
  // ROOT_DEPTH parents above the thread: the root is found.
  const fits = chain(ROOT_DEPTH + 1);
  const found = reachingOf(fits.get(id(ROOT_DEPTH))!, lookIn(fits));
  assert.equal(found.root.root, id(0));
  assert.ok(!found.root.sealed && coversThread(EVERYWHERE, found));
  // One more: the walk stops with a parent still to find.
  const deep = chain(ROOT_DEPTH + 2);
  const cut = reachingOf(deep.get(id(ROOT_DEPTH + 1))!, lookIn(deep));
  assert.deepEqual(cut.root, { project: null, compartment: null, sealed: true, root: id(0), line: null });
  assert.ok(!coversThread(EVERYWHERE, cut));
  // A parent named but gone: sealed in no compartment, never reached by everywhere, a thread or a line.
  const gone = chain(3);
  gone.delete(id(1));
  gone.set(id(2), { ...gone.get(id(2))!, reply_on: { channel: "iMessage", address: "x" } });
  const orphan = reachingOf(gone.get(id(2))!, lookIn(gone));
  assert.equal(orphan.own.root, id(1));
  assert.ok(orphan.root.sealed && orphan.root.project === null);
  const reaches: Reach[] = [
    EVERYWHERE,
    { projects: { kind: "all" }, threads: { kind: "only", threads: [id(1), id(2)] } },
    { projects: { kind: "none" }, threads: { kind: "all_outside" }, lines: ["iMessage"] },
  ];
  for (const reach of reaches) {
    assert.ok(!coversThread(reach, orphan), JSON.stringify(reach));
    assert.ok(!covers(reach, orphan.root));
  }
});
