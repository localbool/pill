// Test 1 (P0-1, P1-5): scale.ts starts its hub with the local node off, and gets
// each tier's concurrency settings; turns never taken fail the tier.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { TIERS, extractScale, hubRssBudget, judgeScale, scaleEnv, uiPlan } from "../lanes/lane4-scale.mjs";
import { parseArgs } from "../lib/args.mjs";

test("scale.ts itself turns the hub's own pill-node off, and scaleEnv sets no PILL_ variable", () => {
  const scale = readFileSync(new URL("../../client/sync/bench/scale.ts", import.meta.url), "utf8");
  assert.match(scale, /spawn\(this\.program, \["run"\], \{\s*env: cleanEnv\(\{[^}]*PILL_HUB_LOCAL_NODE: "off"/);
  const env = scaleEnv("S", { env: {} });
  // scale.ts strips PILL_* from what it passes the hub, so one set here would do nothing.
  assert.equal(Object.keys(env).some((k) => k.startsWith("PILL_")), false);
});

test("every tier sets turn concurrency, and turns overlap (a turn is longer than the gap between hot-thread messages)", () => {
  for (const tier of ["S", "M", "L"]) {
    const e = scaleEnv(tier, { env: {}, out: "/tmp/x.json", hub: "/h", standIn: "/n" });
    for (const k of ["SIM_TURN_PIECES", "SIM_PIECE_MS", "SIM_TURN_EVERY_S", "SIM_HOT"]) assert.ok(Number(e[k]) > 0, `${tier} ${k}`);
    const turnS = (Number(e.SIM_TURN_PIECES) * Number(e.SIM_PIECE_MS)) / 1000;
    const concurrent = (Number(e.SIM_HOT) * turnS) / Number(e.SIM_TURN_EVERY_S);
    assert.ok(concurrent >= 25, `${tier}: ~${concurrent} turns at once`);
    assert.ok(turnS < Number(e.SIM_TURN_EVERY_S), `${tier}: a thread's turn ends before its next message`);
    assert.equal(e.SIM_OUT, "/tmp/x.json");
    assert.equal(e.SIM_HUB, "/h");
    assert.equal(e.SIM_NODE, "/n");
  }
  assert.equal(scaleEnv("S", { env: { PILL_E2E_S_SIM_HOT: "7" } }).SIM_HOT, "7");
  assert.equal(TIERS.S.SIM_THREADS, 1000);
});

test("turns never taken (or not reported) break the tier; threads seeded is reported", () => {
  const r = { scale: { threads: 1001, threads_seeded: 1000, threads_at_end: 1001 }, sustained: { write_to_client_ms: { p95: 40 } }, turns: { never_taken: 380, pieces_sent: 10, pieces_acked: 10, live_piece_ms: { p95: 30 } }, errors: { total: 0, copies: [] }, hub_memory: { rss_mib_peak: 200 } };
  const m = extractScale(r);
  assert.equal(m.threadsSeeded, 1000);
  assert.equal(m.threadsAtEnd, 1001);
  assert.ok(judgeScale(m, "S", {}).some((b) => b.metric === "turnsNeverTaken"));
  const unknown = extractScale({ ...r, turns: { ...r.turns, never_taken: undefined } });
  assert.ok(judgeScale(unknown, "S", {}).some((b) => b.metric === "turnsNeverTaken" && b.why === "not measured"));
  assert.deepEqual(judgeScale(extractScale({ ...r, turns: { ...r.turns, never_taken: 0 } }), "S", {}), []);
});

test("the UI driver runs with --ui-only / --ui-tier, not in a plain --fast", () => {
  assert.equal(uiPlan(parseArgs(["--fast"]), {}).on, false);
  const u = parseArgs(["--lane", "4", "--ui-only", "--ui-tier", "S"]);
  assert.deepEqual(u.tiers, []);
  assert.deepEqual(uiPlan(u, {}), { on: true, tier: "S" });
  assert.deepEqual(uiPlan(parseArgs(["--live"]), {}), { on: true, tier: "M" });
  assert.equal(uiPlan(parseArgs(["--fast"]), { PILL_E2E_UI_SCALE: "1" }).on, true);
});

// Review 2: Tier S hub RSS is held to 256 MiB + 12 KiB per hub revision (the saturate phase writes as fast
// as the box allows, so a faster host holds several times the revisions), not a flat 768 MiB.
const scaleResult = (hubRevision, rssMiB, saturateWrites) => ({
  scale: { threads_seeded: 1000, hub_revision: hubRevision },
  sustained: { write_to_client_ms: { p95: 40 } },
  saturate: { writes: saturateWrites, writes_per_s: saturateWrites / 5 },
  turns: { never_taken: 0, pieces_sent: 10, pieces_acked: 10, live_piece_ms: { p95: 30 } },
  errors: { total: 0, copies: [] },
  hub_memory: { rss_mib_peak: rssMiB },
});

test("extractScale keeps hubRevision and saturateWrites", () => {
  const m = extractScale(scaleResult(18899, 215, 9000));
  assert.equal(m.hubRevision, 18899);
  assert.equal(m.saturateWrites, 9000);
  const none = extractScale({});
  assert.equal(none.hubRevision, undefined);
  assert.equal(none.saturateWrites, undefined);
});

test("Tier S hub RSS budget scales with hub revisions: Boat and Home runs pass, a leak fails", () => {
  for (const [rev, rss, budget] of [
    [18899, 215, 477.5], // Boat
    [65691, 629, 1025.8], // Home run 1
    [90208, 810, 1313.1], // Home run 2
  ]) {
    const m = extractScale(scaleResult(rev, rss, rev - 1100));
    const b = hubRssBudget(m, "S", {});
    assert.equal(b.source, "revision");
    assert.ok(Math.abs(b.limit - budget) < 0.2, `${rev} revs: budget ${b.limit} ≈ ${budget}`);
    assert.deepEqual(judgeScale(m, "S", {}), [], `${rev} revs, ${rss} MiB passes`);
  }
  const leak = judgeScale(extractScale(scaleResult(18899, 600, 9000)), "S", {});
  const hit = leak.find((x) => x.metric === "hubRssPeakMiB");
  assert.ok(hit, "600 MiB at 18,899 revs fails");
  assert.equal(hit.value, 600);
  assert.ok(Math.abs(hit.limit - 477.5) < 0.2);
  assert.match(hit.basis, /256 MiB \+ 12 KiB × 18899/);
});

test("Tier S hub RSS: explicit PILL_E2E_SLO_S_HUBRSSPEAKMIB wins; missing revision falls back to 768", () => {
  const m = extractScale(scaleResult(90208, 810, 80000));
  const env = { PILL_E2E_SLO_S_HUBRSSPEAKMIB: "700" };
  assert.deepEqual(hubRssBudget(m, "S", env), { limit: 700, source: "env" });
  const broken = judgeScale(m, "S", env);
  assert.equal(broken.length, 1);
  assert.equal(broken[0].metric, "hubRssPeakMiB");
  assert.equal(broken[0].limit, 700);
  assert.deepEqual(judgeScale(m, "S", { PILL_E2E_SLO_S_HUBRSSPEAKMIB: "900" }), []);
  for (const rev of [undefined, null, NaN, Infinity]) {
    const flat = { ...m, hubRevision: rev };
    assert.deepEqual(hubRssBudget(flat, "S", {}), { limit: 768, source: "flat" });
    assert.ok(judgeScale(flat, "S", {}).some((x) => x.metric === "hubRssPeakMiB" && x.limit === 768));
  }
  // M and L keep their flat ceilings.
  assert.deepEqual(hubRssBudget(m, "M", {}), { limit: 2048, source: "flat" });
});
