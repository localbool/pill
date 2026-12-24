// The CLI end to end: dry runs of each mode, the self-test, and (with real
// builds present and PILL_E2E_SMOKE=1, as on offbox) a real Lane 1 + Lane 5.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validateReport } from "../lib/report.mjs";

const E2E = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BIN = join(E2E, "bin/pill-e2e.mjs");

function fakeHome() {
  const home = mkdtempSync(join(tmpdir(), "pill-e2e-cli-home-"));
  for (const d of [".claude", ".codex", ".gemini", ".config/opencode", ".config/muse"]) mkdirSync(join(home, d), { recursive: true });
  return home;
}

function cli(args, env = {}) {
  const out = mkdtempSync(join(tmpdir(), "pill-e2e-cli-out-"));
  const r = spawnSync(process.execPath, [BIN, ...args, "--out", out], { encoding: "utf8", env: { ...process.env, PILL_E2E_REAL_HOME: fakeHome(), PILL_E2E_KEYCHAIN: "0", ...env }, timeout: 1_800_000 });
  const reportPath = join(out, "report.json");
  const report = existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, "utf8")) : null;
  return { ...r, out, report };
}

for (const mode of ["--fast", "--live"]) {
  test(`--dry-run ${mode}: every lane planned, nothing started, a valid report`, () => {
    const r = cli(["--dry-run", mode, "--isolation", "strict"]);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(validateReport(r.report), []);
    assert.equal(r.report.overallPass, true);
    assert.ok(r.report.lanes.every((l) => ["planned", "dormant_pre_v1"].includes(l.status)), JSON.stringify(r.report.lanes.map((l) => [l.id, l.status])));
    assert.equal(r.report.lanes.find((l) => l.id === 7).status, "dormant_pre_v1");
    assert.equal(r.report.isolationProof.mode, "strict");
    assert.ok(existsSync(join(r.out, "report.html")));
  });
}

test("--dry-run --fast --strict passes: every skip in a dry run is expected", () => {
  const r = cli(["--dry-run", "--fast", "--strict", "--isolation", "strict"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.report.overallPass, true);
  assert.deepEqual(r.report.summary.unexpectedSkips, []);
  assert.equal(r.report.summary.strict, true);
});

test("--upgrade-from alone runs Lane 7 (planned in a dry run)", () => {
  const r = cli(["--dry-run", "--upgrade-from", "/opt/pill-1.0/bin"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.report.lanes.map((l) => l.id), [7]);
  assert.equal(r.report.lanes[0].status, "planned");
});

test("--dry-run --lane 2 --harness muse plans one harness", () => {
  const r = cli(["--dry-run", "--lane", "2", "--harness", "muse"]);
  assert.equal(r.status, 0, r.stderr);
  const lane2 = r.report.lanes.find((l) => l.id === 2);
  assert.deepEqual(lane2.checks.filter((c) => c.name.startsWith("harness:")).map((c) => c.name), ["harness:muse"]);
});

test("--dry-run --upgrade-from plans Lane 7 for real", () => {
  const r = cli(["--dry-run", "--lane", "1", "--upgrade-from", "/opt/pill-1.0/bin"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.report.lanes.find((l) => l.id === 7).status, "planned");
});

test("bad arguments exit 2 with the usage", () => {
  const r = spawnSync(process.execPath, [BIN, "--tier", "Q", "--fast"], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--tier takes S, M, L or none/);
});

test("--self-test passes against stubs, in strict isolation on a fake home", () => {
  const r = cli(["--self-test", "--isolation", "strict"]);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.equal(r.report.overallPass, true);
  assert.deepEqual(validateReport(r.report), []);
  assert.ok(r.report.selfTest.length >= 8);
  assert.ok(r.report.selfTest.every((c) => c.status === "pass"), JSON.stringify(r.report.selfTest));
  assert.equal(r.report.lanes.find((l) => l.id === 1).status, "pass");
  assert.equal(r.report.lanes.find((l) => l.id === 6).status, "pass");
  assert.equal(r.report.lanes.find((l) => l.id === 7).status, "pass");
});

test("no browser-automation library anywhere in pill/e2e", () => {
  const files = [];
  const walk = (d) => {
    for (const f of readdirSync(d)) {
      if (f === "node_modules") continue;
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(mjs|js|json)$/.test(f)) files.push(p);
    }
  };
  walk(E2E);
  const banned = ["play" + "wright", "puppe" + "teer", "selen" + "ium-webdriver"];
  for (const f of files) {
    const text = readFileSync(f, "utf8");
    for (const b of banned) {
      assert.doesNotMatch(text, new RegExp(`(import|require)[^\\n]*["']${b}`), `${f} imports ${b}`);
      assert.doesNotMatch(text, new RegExp(`"${b}"\\s*:`), `${f} depends on ${b}`);
    }
  }
  const pkg = JSON.parse(readFileSync(join(E2E, "package.json"), "utf8"));
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.devDependencies, undefined);
});

test("smoke: --lane 1,5 against the real build (PILL_E2E_SMOKE=1)", { skip: process.env.PILL_E2E_SMOKE !== "1" && "set PILL_E2E_SMOKE=1 with a release build (offbox)" }, () => {
  const r = cli(["--lane", "1,5", "--isolation", "strict"]);
  const lanes = r.report?.lanes?.map((l) => ({ id: l.id, status: l.status, failed: l.checks.filter((c) => c.status === "fail").map((c) => `${c.name}: ${String(c.detail).slice(0, 300)}`) }));
  assert.equal(r.status, 0, `${JSON.stringify(lanes, null, 1)}\n${r.stderr.slice(-3000)}`);
  assert.equal(r.report.lanes.find((l) => l.id === 1).status, "pass");
  assert.equal(r.report.lanes.find((l) => l.id === 5).status, "pass");
});
