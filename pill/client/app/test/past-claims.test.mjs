// A task's past threads (gap G20): the hub keeps `past_claims` on an item, oldest first, and `past_count`, every
// claim that ended. The client reads them newest first by `ended_at`; two that ended at the same moment keep the
// hub's order (the one it noted last first). Entries it cannot read are left out, and a row from before the hub
// kept them reads as none.

import { test } from "node:test";
import assert from "node:assert/strict";
import { MODEL_STUBS, load } from "./ts.mjs";

const { pastClaimsOf, pastCountOf } = await load("model", MODEL_STUBS);

const past = (thread, ended_how, ended_at, round = 0, role = "Builder") => ({ thread, role, ended_how, ended_at, round });

test("a row from before the hub kept them has no past threads and counts none", () => {
  assert.deepEqual(pastClaimsOf(undefined), []);
  assert.deepEqual(pastClaimsOf({ id: "itm_1" }), []);
  assert.deepEqual(pastClaimsOf({ past_claims: null }), []);
  assert.equal(pastCountOf(undefined), 0);
  assert.equal(pastCountOf({ id: "itm_1" }), 0);
  assert.equal(pastCountOf({ past_count: -2 }), 0);
  assert.equal(pastCountOf({ past_count: "3" }), 0);
});

test("past threads read newest first by when they ended, and the store is left as it was", () => {
  const claims = [past("thr_a", "finished", 100, 0), past("thr_b", "handed_back", 300, 1), past("thr_c", "timed_out", 200, 2)];
  const row = { past_claims: claims, past_count: 3 };
  assert.deepEqual(
    pastClaimsOf(row).map((p) => p.thread),
    ["thr_b", "thr_c", "thr_a"],
  );
  assert.deepEqual(row.past_claims.map((p) => p.thread), ["thr_a", "thr_b", "thr_c"], "not sorted in place");
  assert.equal(pastCountOf(row), 3);
});

test("two that ended at the same moment keep the hub's order, the one it noted last first", () => {
  const row = { past_claims: [past("thr_a", "stopped", 500), past("thr_b", "handed_back", 500), past("thr_c", "finished", 400), past("thr_d", "timed_out", 500)] };
  assert.deepEqual(
    pastClaimsOf(row).map((p) => p.thread),
    ["thr_d", "thr_b", "thr_a", "thr_c"],
  );
});

test("all four ends read, a missing role or round reads empty or zero, and entries it cannot read are left out", () => {
  const row = {
    past_claims: [
      past("thr_a", "finished", 1),
      past("thr_b", "stopped", 2),
      past("thr_c", "timed_out", 3),
      past("thr_d", "handed_back", 4),
      { thread: "thr_e", ended_how: "handed_back", ended_at: 5 },
      { thread: "thr_f", ended_how: "vanished", ended_at: 6 },
      { thread: 7, ended_how: "finished", ended_at: 7 },
      { thread: "thr_h", ended_how: "finished" },
      null,
    ],
    past_count: 9,
  };
  const read = pastClaimsOf(row);
  assert.deepEqual(read.map((p) => p.ended_how), ["handed_back", "handed_back", "timed_out", "stopped", "finished"]);
  assert.deepEqual(read[0], { thread: "thr_e", role: "", ended_how: "handed_back", ended_at: 5, round: 0 });
  assert.equal(pastCountOf(row), 9, "the count is the hub's, those cut from the list included");
});
