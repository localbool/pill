import assert from "node:assert/strict";
import { test } from "node:test";
import { ArgError, HARNESSES, parseArgs } from "../lib/args.mjs";

test("--fast runs Lanes 1, 3, 4, 5 and 8, Tier S, and keeps the Lane 7 slot (dormant)", () => {
  const p = parseArgs(["--fast"]);
  assert.equal(p.mode, "fast");
  assert.deepEqual(p.lanes, [1, 3, 4, 5, 7, 8]);
  assert.deepEqual(p.tiers, ["S"]);
  assert.equal(p.live, false);
  assert.equal(p.upgradeFrom, null);
});

test("--live runs Lanes 1-6 and 8, Tiers M and L, every harness", () => {
  const p = parseArgs(["--live"]);
  assert.deepEqual(p.lanes, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(p.tiers, ["M", "L"]);
  assert.deepEqual(p.harnesses, HARNESSES);
  assert.equal(p.live, true);
});

test("--lane takes a list, and alone is its own mode", () => {
  const p = parseArgs(["--lane", "5,1", "--lane=3"]);
  assert.equal(p.mode, "lanes");
  assert.deepEqual(p.lanes, [1, 3, 5]);
  assert.deepEqual(parseArgs(["--lane", "8"]).lanes, [8]);
  assert.throws(() => parseArgs(["--lane", "9"]), ArgError);
});

test("--harness filters Lane 2 and refuses unknown harnesses", () => {
  assert.deepEqual(parseArgs(["--live", "--harness", "codex,muse"]).harnesses, ["codex", "muse"]);
  assert.deepEqual(parseArgs(["--live", "--harness", "all"]).harnesses, HARNESSES);
  assert.deepEqual(parseArgs(["--live", "--all"]).harnesses, HARNESSES);
  assert.throws(() => parseArgs(["--live", "--harness", "cursor"]), /unknown harness/);
});

test("--tier filters Lane 4", () => {
  assert.deepEqual(parseArgs(["--fast", "--tier", "s,m"]).tiers, ["S", "M"]);
  assert.throws(() => parseArgs(["--fast", "--tier", "XL"]), ArgError);
});

test("--upgrade-from adds Lane 7 to any selection", () => {
  const p = parseArgs(["--lane", "1", "--upgrade-from", "/opt/pill-1.0"]);
  assert.deepEqual(p.lanes, [1, 7]);
  assert.equal(p.upgradeFrom, "/opt/pill-1.0");
  assert.throws(() => parseArgs(["--fast", "--upgrade-from"]), /needs a value/);
});

test("--dry-run and --self-test", () => {
  const d = parseArgs(["--dry-run", "--live"]);
  assert.equal(d.dryRun, true);
  assert.equal(d.mode, "live");
  const s = parseArgs(["--self-test"]);
  assert.equal(s.mode, "self-test");
  assert.equal(s.dryRun, true);
  assert.deepEqual(s.lanes, [1, 2, 3, 4, 5, 6, 7, 8]);
});

test("a mode is required, and two modes are refused", () => {
  assert.throws(() => parseArgs([]), /say what to run/);
  assert.throws(() => parseArgs(["--fast", "--live"]), /two modes/);
  assert.throws(() => parseArgs(["--frobnicate"]), /unknown argument/);
  assert.equal(parseArgs(["--help"]).help, true);
});

test("isolation is strict offbox and in CI, attributed on a shared Mac, and can be named", () => {
  assert.equal(parseArgs(["--fast"], {}).isolation, "attributed");
  assert.equal(parseArgs(["--fast"], { OFFBOX_RUN_ID: "r1" }).isolation, "strict");
  assert.equal(parseArgs(["--fast"], { CI: "1" }).isolation, "strict");
  assert.equal(parseArgs(["--fast", "--isolation", "strict"], {}).isolation, "strict");
  assert.throws(() => parseArgs(["--fast", "--isolation", "loose"]), ArgError);
});

test("--out, --bin-dir, --strict, --keep, --json", () => {
  const p = parseArgs(["--fast", "--out", "/tmp/x", "--bin-dir", "/tmp/b", "--strict", "--keep", "--json"]);
  assert.equal(p.out, "/tmp/x");
  assert.equal(p.binDir, "/tmp/b");
  assert.equal(p.strict, true);
  assert.equal(p.keep, true);
  assert.equal(p.json, true);
});

test("--scale is --tier; --tier none; --ui-tier and --ui-only; --upgrade-from alone is Lane 7", () => {
  assert.deepEqual(parseArgs(["--fast", "--scale", "m,l"]).tiers, ["M", "L"]);
  assert.deepEqual(parseArgs(["--lane", "4", "--tier", "none"]).tiers, []);
  const u = parseArgs(["--lane", "4", "--ui-only", "--ui-tier", "s"]);
  assert.equal(u.uiOnly, true);
  assert.equal(u.uiTier, "S");
  assert.deepEqual(u.tiers, []);
  assert.deepEqual(u.lanes, [4]);
  const alone = parseArgs(["--ui-only"]);
  assert.deepEqual([alone.mode, alone.lanes, alone.uiTier], ["lanes", [4], "S"]);
  assert.throws(() => parseArgs(["--lane", "4", "--ui-tier", "XL"]), /--ui-tier takes/);
  const up = parseArgs(["--upgrade-from", "/opt/pill-1.0"]);
  assert.deepEqual([up.mode, up.lanes], ["lanes", [7]]);
});
