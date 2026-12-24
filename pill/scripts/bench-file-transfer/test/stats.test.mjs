import { test } from "node:test";
import assert from "node:assert/strict";

import { median, percentile, round, summary, throughput } from "../lib/stats.mjs";

test("percentiles interpolate between closest ranks; nulls are skipped", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(percentile([1, 2, 3, 4, 5], 95), 4.8);
  assert.equal(percentile([7], 95), 7);
  assert.equal(percentile([null, undefined, NaN], 50), null);
  assert.deepEqual(summary([10, null, 30, 20]), { median: 20, p95: 29, min: 10, max: 30, n: 3 });
  assert.equal(summary([]).median, null);
});

test("throughput in MB/s (10^6) and Mbps", () => {
  const t = throughput(50_000_000, 10_000);
  assert.equal(t.MBps, 5);
  assert.equal(t.mbps, 40);
  assert.equal(throughput(1, 0).MBps, null);
  assert.equal(round(1.23456, 2), 1.23);
  assert.equal(round(null), null);
});
