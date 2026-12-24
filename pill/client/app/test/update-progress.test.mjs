// How far an update under way has come (src/fleet/progress.ts), with no page: each part's stage in words, one
// weighted share of the whole rollout for its bar (indeterminate until something is placed, never a made-up share),
// the steps (Machines, Hub, Done) with who is at each, the clock and the hub's last word. And `fleet.status` as the
// app reads it (src/fleet/data.ts `readProgress`): a stage from a newer side is `unknown`, counts only when counts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const P = await load("fleet/progress");
const counts = (c = {}) => ({ nodes: 0, done: 0, updating: 0, waiting: 0, queued_offline: 0, failed: 0, rolled_back: 0, skipped: 0, ...c });
const roll = (r = {}) => ({ state: "rolling", wave: 1, include_hub: true, counts: counts(), updated_at: 0, ...r });

test("a part's stage in words: only while under way, the state's own words otherwise", () => {
  assert.equal(P.stageWords("staging", { stage: "fetching_manifest" }), "Checking release");
  assert.equal(P.stageWords("staging", { stage: "downloading", bytes_done: 21_000_000, bytes_total: 50_000_000 }), "Downloading 42%");
  assert.equal(P.stageWords("staging", { stage: "downloading", bytes_done: 12_400_000 }), "Downloading 12 MB");
  assert.equal(P.stageWords("staging", { stage: "downloading" }), "Downloading");
  assert.equal(P.stageWords("staging", { stage: "verifying" }), "Verifying");
  assert.equal(P.stageWords("staging", { stage: "unpacking" }), "Unpacking");
  // A drain waits on turns, background agents and jobs as one count: its words name none of them (never "turns").
  assert.equal(P.stageWords("draining", { stage: "draining", active_turns: 2 }), "Waiting for 2 to finish");
  assert.equal(P.stageWords("draining", { stage: "draining", active_turns: 1 }), "Waiting for 1 to finish");
  assert.equal(P.stageWords("draining", { stage: "draining", active_turns: 0 }), "", "none left: the state's own words stand");
  assert.equal(P.stageWords("draining", { stage: "draining" }), "", "no count: the state's own words stand");
  assert.doesNotMatch(P.stageWords("draining", { stage: "draining", active_turns: 3 }), /\bturns?\b/);
  assert.equal(P.stageWords("swapping", { stage: "restarting" }), "Restarting");
  assert.equal(P.stageWords("staging", { stage: "unknown" }), "");
  assert.equal(P.stageWords("staging"), "");
  // Settled or not begun: a stale stage left on a part says nothing.
  for (const s of ["done", "failed", "waiting", "current", "rolled_back", "skipped", "queued_offline"]) assert.equal(P.stageWords(s, { stage: "downloading", bytes_done: 1, bytes_total: 2 }), "", s);
  // Never 100% before it is whole.
  assert.equal(P.stageWords("staging", { stage: "downloading", bytes_done: 999, bytes_total: 1000 }), "Downloading 99%");
  assert.equal(P.stageWords("staging", { stage: "downloading", bytes_done: 5000, bytes_total: 1000 }), "Downloading 100%");
});

test("a part's share climbs with its stage, the download spread over its bytes", () => {
  const order = [
    P.partShare("waiting"),
    P.partShare("staging", { stage: "fetching_manifest" }),
    P.partShare("staging", { stage: "downloading", bytes_done: 0, bytes_total: 100 }),
    P.partShare("staging", { stage: "downloading", bytes_done: 50, bytes_total: 100 }),
    P.partShare("staging", { stage: "verifying" }),
    P.partShare("staging", { stage: "unpacking" }),
    P.partShare("draining", { stage: "draining", active_turns: 3 }),
    P.partShare("swapping", { stage: "restarting" }),
    P.partShare("done"),
  ];
  for (let i = 1; i < order.length; i++) assert.ok(order[i] > order[i - 1], `step ${i}: ${order}`);
  assert.equal(order[0], 0);
  assert.equal(order.at(-1), 1);
  // Half the bytes: half way through the download's share.
  assert.ok(Math.abs(order[3] - (P.STAGE_AT.downloading + P.STAGE_AT.verifying) / 2) < 1e-9);
  // No stage said: placed by the state, as an older node.
  assert.equal(P.partShare("draining"), P.STAGE_AT.draining);
  assert.equal(P.partShare("swapping"), P.STAGE_AT.restarting);
  // A part that failed or rolled back is no progress: never a finished part.
  assert.equal(P.partShare("failed"), 0);
  assert.equal(P.partShare("rolled_back"), 0);
});

test("the rollout's share: weighted, from the list or the counts, indeterminate until something is placed", () => {
  // Starting: no machine counted, the hub's wave not come.
  assert.equal(P.rolloutShare(roll({ wave: 0 }), [], null), null);
  // The hub alone saying nothing finer: the bar sweeps.
  assert.equal(P.rolloutShare(roll({ wave: 4 }), [], { state: "staging" }), null);
  // The hub alone, downloading half: a share.
  const half = P.rolloutShare(roll({ wave: 4 }), [], { state: "staging", progress: { stage: "downloading", bytes_done: 1, bytes_total: 2 } });
  assert.ok(half > 0.3 && half < 0.4, String(half));
  // One machine and the hub: the machine done is half.
  assert.equal(P.rolloutShare(roll({ counts: counts({ nodes: 1, done: 1 }) }), [{ state: "done" }], { state: "waiting" }), 0.5);
  // Skipped machines are in no share.
  assert.equal(P.rolloutShare(roll({ include_hub: false, counts: counts({ nodes: 1, done: 1 }) }), [{ state: "done" }, { state: "skipped" }], null), 1);
  // No list read yet: the record's counts place them.
  const byCounts = P.rolloutShare(roll({ include_hub: false, counts: counts({ nodes: 4, done: 2, updating: 1, waiting: 1 }) }), null, null);
  assert.ok(byCounts > 0.5 && byCounts < 0.55, String(byCounts));
  // A machine's bytes move the bar.
  const at = (d) => P.rolloutShare(roll({ include_hub: false, counts: counts({ nodes: 1, updating: 1 }) }), [{ state: "staging", progress: { stage: "downloading", bytes_done: d, bytes_total: 100 } }], null);
  assert.ok(at(80) > at(20));
  // Done is whole.
  assert.equal(P.rolloutShare(roll({ state: "done" }), [], null), 1);
  assert.equal(P.percent(0.999), 99);
  assert.equal(P.percent(1), 100);
  assert.equal(P.percent(-1), 0);
});

test("the steps: Machines, then the Hub, then Done, each saying who is at it", () => {
  const steps = (r, hub) => P.rolloutSteps(roll(r), hub).map((s) => `${s.name}:${s.state}:${s.detail}`);
  assert.deepEqual(steps({ wave: 1, counts: counts({ nodes: 1 }) }, { state: "waiting" }), ["Machines:active:Updating", "Hub:next:Waiting", "Done:next:"]);
  // The count is the "Machines updated" row's: never said again on the step.
  assert.deepEqual(steps({ wave: 2, counts: counts({ nodes: 21, done: 9, failed: 1, rolled_back: 1 }) }, { state: "waiting" }), ["Machines:active:Updating", "Hub:next:Waiting", "Done:next:"]);
  assert.deepEqual(steps({ wave: 4, counts: counts({ nodes: 3, done: 3 }) }, { state: "staging", progress: { stage: "downloading", bytes_done: 1, bytes_total: 4 } }), [
    "Machines:done:Updated",
    "Hub:active:Downloading 25%",
    "Done:next:",
  ]);
  assert.deepEqual(steps({ wave: 4, counts: counts({ nodes: 3, done: 3 }) }, { state: "swapping", progress: { stage: "restarting" } }), ["Machines:done:Updated", "Hub:active:Restarting", "Done:next:"]);
  // Paused: the step under way is stopped.
  assert.deepEqual(steps({ state: "paused", wave: 1, counts: counts({ nodes: 2, done: 1 }) }, { state: "waiting" }), ["Machines:stopped:Paused", "Hub:next:Waiting", "Done:next:"]);
  // Halted by the breaker: a warning, never the pause mark.
  assert.deepEqual(steps({ state: "halted", wave: 1, counts: counts({ nodes: 2, failed: 2 }) }, { state: "waiting" }), ["Machines:fault:Stopped", "Hub:next:Waiting", "Done:next:"]);
  assert.deepEqual(steps({ state: "halted", wave: 4 }, { state: "staging" }), ["Hub:fault:Stopped", "Done:next:"]);
  assert.deepEqual(steps({ state: "paused", wave: 4 }, { state: "staging" }), ["Hub:stopped:Paused", "Done:next:"]);
  // The hub alone: no Machines step.
  assert.deepEqual(steps({ wave: 4 }, { state: "staging" }), ["Hub:active:Updating", "Done:next:"]);
  // The machines alone: no Hub step.
  assert.deepEqual(steps({ include_hub: false, counts: counts({ nodes: 2 }) }, null), ["Machines:active:Updating", "Done:next:"]);
  // Done; the hub skipped or failed is said so, never "Updated".
  assert.deepEqual(steps({ state: "done", wave: 4, counts: counts({ nodes: 1, done: 1 }) }, { state: "done" }), ["Machines:done:Updated", "Hub:done:Updated", "Done:done:"]);
  assert.deepEqual(steps({ state: "done", wave: 4 }, { state: "skipped" }), ["Hub:done:Not updated", "Done:done:"]);
  assert.deepEqual(steps({ state: "halted", wave: 4 }, { state: "failed" }), ["Hub:fault:Failed", "Done:next:"]);
  // Never a mid-dot (fleet.test's floor).
  for (const s of P.rolloutSteps(roll({ wave: 4, counts: counts({ nodes: 5, done: 2, failed: 1 }) }), { state: "staging" })) assert.doesNotMatch(s.detail, /·/);
});

test("machines outside the rollout's plan never move the bar; a list capped short of them places the rest", () => {
  // A catch-up of 1 machine among 4: the other 3 are listed as `current` (kept out, or joined since), never parts.
  const list = [{ state: "waiting" }, { state: "current" }, { state: "current" }, { state: "current" }];
  assert.equal(P.rolloutShare(roll({ include_hub: false, counts: counts({ nodes: 1, waiting: 1 }) }), list, null), 0);
  assert.equal(P.rolloutShare(roll({ counts: counts({ nodes: 1, waiting: 1 }) }), list, { state: "waiting" }), 0);
  // Done ones are whole by the counts, whatever the list holds.
  assert.equal(P.rolloutShare(roll({ include_hub: false, counts: counts({ nodes: 2, done: 1, waiting: 1 }) }), [...list, { state: "done" }], null), 0.5);
  // Three under way, the list (capped) reaches one: the other two at a busy state's start.
  const share = P.rolloutShare(roll({ include_hub: false, counts: counts({ nodes: 3, updating: 3 }) }), [{ state: "swapping" }], null);
  assert.ok(Math.abs(share - (P.STAGE_AT.restarting + 2 * P.STAGE_AT.fetching_manifest) / 3) < 1e-9, String(share));
  // Back on the target: the list says done a moment before the record's counts do. Never below where it was.
  const restarting = P.rolloutShare(roll({ include_hub: false, counts: counts({ nodes: 1, updating: 1 }) }), [{ state: "swapping", progress: { stage: "restarting" } }], null);
  const back = P.rolloutShare(roll({ include_hub: false, counts: counts({ nodes: 1, updating: 1 }) }), [{ state: "done" }], null);
  assert.ok(back >= restarting, `${back} < ${restarting}`);
  assert.equal(back, 1);
  assert.equal(P.rolloutShare(roll({ counts: counts({ nodes: 1, updating: 1 }) }), [{ state: "done" }], { state: "waiting" }), 0.5);
  // Done ones the record already counts are never counted twice.
  const counted = P.rolloutShare(roll({ include_hub: false, counts: counts({ nodes: 2, done: 1, updating: 1 }) }), [{ state: "done" }], null);
  assert.ok(Math.abs(counted - (1 + P.STAGE_AT.fetching_manifest) / 2) < 1e-9, String(counted));
  // More busy rows listed than the record counts (a stale read): no more than it counts.
  const over = P.rolloutShare(roll({ include_hub: false, counts: counts({ nodes: 2, updating: 1, waiting: 1 }) }), [{ state: "swapping" }, { state: "swapping" }], null);
  assert.ok(Math.abs(over - P.STAGE_AT.restarting / 2) < 1e-9, String(over));
});

test("the plan's machines already on the target: never a dip when a busy one comes back, never counted twice", () => {
  const near = (a, b) => Math.abs(a - b) < 1e-9;
  const swapping = { state: "swapping", progress: { stage: "restarting" }, at: 200 };
  // An interrupting catch-up plans every machine: 3 already on the target (listed `current` with the plan's time) and
  // 1 behind. The record counts the 3 done; the one behind restarts, then is listed done before the record says so.
  const pre = [{ state: "current", at: 100 }, { state: "current", at: 100 }, { state: "current", at: 100 }];
  const catchUp = (c, last) => P.rolloutShare(roll({ include_hub: false, counts: counts({ nodes: 4, ...c }) }), [...pre, last], null);
  const restarting = catchUp({ done: 3, updating: 1 }, swapping);
  assert.equal(P.percent(restarting), 98);
  const back = catchUp({ done: 3, updating: 1 }, { state: "done", at: 300 });
  assert.equal(back, 1, "whole, never 98% then 75%");
  assert.equal(catchUp({ done: 4 }, { state: "done", at: 300 }), 1, "settled: the same, not past it");
  // With the hub after it: the machines whole, the hub waiting.
  assert.equal(P.rolloutShare(roll({ counts: counts({ nodes: 4, done: 3, updating: 1 }) }), [...pre, { state: "done", at: 300 }], { state: "waiting" }), 0.8);

  // A re-run after a cancel: 2 the cancel left updated (`current`, the plan's time), 1 outside the plan (`current`,
  // `at` 0: never one of its parts), 1 restarting and 2 waiting, then the hub.
  const rerun = (c, mover) =>
    P.rolloutShare(
      roll({ counts: counts({ nodes: 5, ...c }) }),
      [{ state: "current", at: 100 }, { state: "current", at: 100 }, { state: "current", at: 0 }, mover, { state: "waiting", at: 100 }, { state: "waiting", at: 100 }],
      { state: "waiting" },
    );
  const before = rerun({ done: 2, updating: 1, waiting: 2 }, swapping);
  assert.ok(near(before, (2 + P.STAGE_AT.restarting) / 6), String(before));
  const gap = rerun({ done: 2, updating: 1, waiting: 2 }, { state: "done", at: 300 });
  assert.ok(gap >= before, `${gap} < ${before}`);
  assert.ok(near(gap, 3 / 6), String(gap));
  const settled = rerun({ done: 3, waiting: 2 }, { state: "done", at: 300 });
  assert.ok(near(settled, 3 / 6), `settled ${settled}: the same, never counted twice`);

  // One the record counts under way that the (capped) list does not reach, beside the plan's current machines and one
  // outside it: at a busy state's start, never taken for done by the one outside the plan (or one with no time said).
  const capped = (extra) =>
    P.rolloutShare(
      roll({ include_hub: false, counts: counts({ nodes: 4, done: 2, updating: 2 }) }),
      [{ state: "current", at: 100 }, { state: "current", at: 100 }, extra, { state: "staging", progress: { stage: "verifying" }, at: 200 }],
      null,
    );
  const expected = (2 + P.STAGE_AT.verifying + P.STAGE_AT.fetching_manifest) / 4;
  assert.ok(near(capped({ state: "current", at: 0 }), expected), String(capped({ state: "current", at: 0 })));
  assert.ok(near(capped({ state: "current" }), expected), String(capped({ state: "current" })));
  // A plan's current machine the list does not reach (capped past 500): the record's done stands, never more. The one
  // listed done may be the one the record already counts, so the one under way is at a busy state's start, never whole.
  const short = P.rolloutShare(roll({ include_hub: false, counts: counts({ nodes: 3, done: 2, updating: 1 }) }), [{ state: "current", at: 100 }, { state: "done", at: 300 }], null);
  assert.ok(near(short, (2 + P.STAGE_AT.fetching_manifest) / 3), String(short));
});

test("a re-run read before the hub rebuilds its plan: the last run's current machines are never taken for this run's", () => {
  // Start, cancel during the canary (the cancel stamps the untold machine `current`, `at` 4000), start again at 5000:
  // the record already counts the new canary under way, the list is still the last run's book.
  const stale = [{ state: "current", at: 4000 }];
  const rerun = P.rolloutShare(roll({ started_at: 5000, counts: counts({ nodes: 1, updating: 1 }) }), stale, { state: "waiting" });
  assert.equal(P.percent(rerun), 1, `${rerun}: never 50% then 1%`);
  assert.ok(Math.abs(rerun - P.STAGE_AT.fetching_manifest / 2) < 1e-9, String(rerun));
  // 3 machines: 0%, never 25%.
  const three = P.rolloutShare(roll({ started_at: 5000, counts: counts({ nodes: 3, updating: 1, waiting: 2 }) }), [...stale, { state: "current", at: 4000 }, { state: "current", at: 4000 }], { state: "waiting" });
  assert.equal(P.percent(three), 0, String(three));
  // Once the hub rebuilds the plan it stamps every entry from the run's start on: those already current count again.
  const rebuilt = P.rolloutShare(
    roll({ include_hub: false, started_at: 5000, counts: counts({ nodes: 4, done: 3, updating: 1 }) }),
    [{ state: "current", at: 5000 }, { state: "current", at: 5200 }, { state: "current", at: 5200 }, { state: "done", at: 5600 }],
    null,
  );
  assert.equal(rebuilt, 1, "this run's current machines: whole, never 75%");
});

test("a failed or halted update never reads as done: failures are no progress, and the step says so", () => {
  // Halted at the hub's wave, the hub failed: every machine done, but never 100%.
  const r = roll({ state: "halted", wave: 4, counts: counts({ nodes: 3, done: 3 }) });
  const share = P.rolloutShare(r, [], { state: "failed" });
  assert.equal(share, 0.75);
  assert.ok(P.percent(share) < 100);
  assert.deepEqual(P.rolloutSteps(r, { state: "failed" }).map((s) => `${s.key}:${s.state}:${s.detail}`), ["machines:done:Updated", "hub:fault:Failed", "done:next:"]);
  // The hub alone, failed: 0, not 100.
  assert.equal(P.rolloutShare(roll({ state: "halted", wave: 4 }), [], { state: "failed" }), 0);
  // The breaker with 2 of 10 failed: no share made of failures.
  assert.equal(P.rolloutShare(roll({ state: "halted", include_hub: false, counts: counts({ nodes: 10, failed: 2, waiting: 8 }) }), null, null), 0);
  // Past the machines with some failed: "Finished", never "Updated".
  assert.equal(P.rolloutSteps(roll({ wave: 4, counts: counts({ nodes: 3, done: 2, failed: 1 }) }), { state: "staging" })[0].detail, "Finished");
  assert.equal(P.rolloutSteps(roll({ wave: 4, counts: counts({ nodes: 3, done: 2, rolled_back: 1 }) }), { state: "staging" })[0].detail, "Finished");
  // The hub's download failed and it tries again at its next look: "Retrying", under way.
  const retry = P.rolloutSteps(roll({ wave: 4, counts: counts({ nodes: 1, done: 1 }) }), { state: "waiting", code: "fetch_failed" })[1];
  assert.deepEqual([retry.state, retry.detail], ["active", "Retrying"]);
  // Before its wave, a hub that waits is just waiting.
  assert.equal(P.rolloutSteps(roll({ wave: 2, counts: counts({ nodes: 1 }) }), { state: "waiting", code: "fetch_failed" })[1].detail, "Waiting");
});

test("a step is heard once: its words, or its state where it has none", () => {
  const heard = (r, hub) => P.rolloutSteps(roll(r), hub).map((s) => P.stepHeard(s));
  // Every step with words says them alone; the Done step to come says "next", once ended nothing more.
  assert.deepEqual(heard({ wave: 1, counts: counts({ nodes: 1 }) }, { state: "waiting" }), ["", "", "next"]);
  assert.deepEqual(heard({ state: "paused", wave: 1, counts: counts({ nodes: 1 }) }, { state: "waiting" }), ["", "", "next"]);
  assert.deepEqual(heard({ state: "done", wave: 4, counts: counts({ nodes: 1, done: 1 }) }, { state: "done" }), ["", "", ""]);
  for (const s of P.rolloutSteps(roll({ state: "paused", wave: 4 }), { state: "staging" })) assert.ok(!P.stepHeard(s) || !s.detail, `${s.key} heard twice`);
});

test("the clock and the last word", () => {
  assert.equal(P.elapsed(0), "0:00");
  assert.equal(P.elapsed(42_000), "0:42");
  assert.equal(P.elapsed(25 * 60_000 + 12_000), "25:12");
  assert.equal(P.elapsed(3_900_000), "1:05:00");
  assert.equal(P.elapsed(-5), "0:00");
  // The latest of the record, a machine under way, the hub: a settled machine's old word does not count.
  assert.equal(P.lastHeard({ updated_at: 100 }, [{ state: "staging", at: 300 }, { state: "done", at: 900 }], { at: 200 }), 300);
  assert.equal(P.lastHeard({ updated_at: 100 }, null, { at: 500 }), 500);
  assert.equal(P.lastHeard({ updated_at: 100 }, null, {}), 100);
});

test("fleet.status's progress as the app reads it: a newer stage is unknown, only counts that are counts", async () => {
  const D = await load("fleet/data", {
    "solid-js": "const createSignal = (v) => { let x = v; return [() => x, (n) => (x = typeof n === 'function' ? n(x) : n)]; };",
    "../sync": "const read = async () => { throw new Error('no hub'); }; const send = () => ({ answer: Promise.resolve({ ok: false }) });",
    "../ui": "const str = (v) => (typeof v === 'string' ? v : '');",
  });
  assert.deepEqual(D.readProgress({ stage: "downloading", bytes_done: 5, bytes_total: 10 }), { stage: "downloading", bytes_done: 5, bytes_total: 10 });
  assert.deepEqual(D.readProgress({ stage: "defragmenting", bytes_done: 5, extra: true }), { stage: "unknown", bytes_done: 5 });
  assert.deepEqual(D.readProgress({ stage: "draining", active_turns: 2.7 }), { stage: "draining", active_turns: 2 });
  assert.deepEqual(D.readProgress({ bytes_done: "5", bytes_total: -1, active_turns: Number.NaN }), undefined);
  assert.equal(D.readProgress(null), undefined);
  assert.equal(D.readProgress("downloading"), undefined);
});
