import assert from "node:assert/strict";
import { test } from "node:test";
import * as lane7 from "../lanes/lane7-upgrade.mjs";
import { locateBinaries } from "../lib/hub.mjs";
import { LaneRecorder, PASS } from "../lib/report.mjs";
import { createSandbox } from "../lib/sandbox.mjs";
import { makeStubBinDir } from "../lib/stubs.mjs";

const ctxFor = (sandbox, upgradeFrom, bins) => ({ plan: { upgradeFrom, binDir: null, mode: "lanes", live: false }, sandbox, bins, report: {} });

test("without --upgrade-from the slot is dormant and fails nothing", async () => {
  const sb = createSandbox();
  const lane = new LaneRecorder(7, lane7.name);
  await lane7.run(ctxFor(sb, null, null), lane);
  const j = lane.toJSON();
  assert.equal(j.status, "dormant_pre_v1");
  assert.ok(j.checks.every((c) => c.status !== "fail"));
  const planned = new LaneRecorder(7, lane7.name);
  lane7.plan(ctxFor(sb, null, null), planned);
  assert.equal(planned.toJSON().status, "dormant_pre_v1");
  sb.cleanup();
});

test("--upgrade-from a folder with no build fails clearly", async () => {
  const sb = createSandbox();
  const cur = makeStubBinDir(sb.dir("cur"));
  const lane = new LaneRecorder(7, lane7.name);
  await lane7.run(ctxFor(sb, sb.dir("nothing-here"), locateBinaries(cur)), lane);
  const j = lane.toJSON();
  assert.equal(j.status, "fail");
  assert.match(j.checks[0].detail, /no pill-hub/);
  sb.cleanup();
});

test("--upgrade-from runs clean-stop, mid-turn and mixed-wire (stub N-1 → N with a schema bump)", async () => {
  const sb = createSandbox();
  const prev = makeStubBinDir(sb.dir("prev"), { version: "1.0.0", schema: 1 });
  const cur = makeStubBinDir(sb.dir("cur"), { version: "1.1.0", schema: 2 });
  const lane = new LaneRecorder(7, lane7.name);
  await lane7.run(ctxFor(sb, prev, locateBinaries(cur)), lane);
  const j = lane.toJSON();
  const by = Object.fromEntries(j.checks.map((c) => [c.name, c]));
  assert.equal(by.binaries.status, PASS, by.binaries.detail);
  assert.equal(by["clean-stop"].status, PASS, by["clean-stop"].detail);
  assert.match(by["clean-stop"].detail, /schema 1 → 2/);
  assert.equal(by["mid-turn"].status, PASS, by["mid-turn"].detail);
  assert.equal(by["mixed-wire"].status, PASS, by["mixed-wire"].detail);
  assert.equal(j.status, PASS);
  sb.cleanup();
});

test("a downgrade (N older than the record) is caught as a failure", async () => {
  const sb = createSandbox();
  const prev = makeStubBinDir(sb.dir("prev"), { version: "1.1.0", schema: 3 });
  const cur = makeStubBinDir(sb.dir("cur"), { version: "1.0.0", schema: 2 });
  const lane = new LaneRecorder(7, lane7.name);
  await lane7.run(ctxFor(sb, prev, locateBinaries(cur)), lane);
  const clean = lane.toJSON().checks.find((c) => c.name === "clean-stop");
  assert.equal(clean.status, "fail");
  sb.cleanup();
});

test("lostBetween names every row kind and transcript that shrank", () => {
  const before = { rows: { project: 3, thread: 6 }, transcripts: { t1: 9 }, revision: 40 };
  assert.deepEqual(lane7.lostBetween(before, { rows: { project: 3, thread: 6 }, transcripts: { t1: 12 }, revision: 41 }), []);
  const lost = lane7.lostBetween(before, { rows: { project: 2, thread: 6 }, transcripts: { t1: 4 }, revision: 39 });
  assert.equal(lost.length, 3);
  assert.match(lost.join(";"), /project: 3 → 2/);
  assert.match(lost.join(";"), /transcript t1: 9 → 4/);
  assert.match(lost.join(";"), /revision went back/);
});
