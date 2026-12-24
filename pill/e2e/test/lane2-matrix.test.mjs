// Lane 2's harness and cell registry: Pi is a first-class harness, every
// reliability cell is registered with what it guards, a dry run plans them,
// and a harness that cannot run is skipped (named), never failed. No hub, no
// account: the live cells themselves run only with --live and fixture slots.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { HARNESSES, parseArgs } from "../lib/args.mjs";
import { SCRUBBED_ENV_PREFIXES, protectedRoots } from "../lib/sandbox.mjs";
import { HARNESS_HOME_DIRS } from "../lib/isolation.mjs";
import { expectedSkip, finalizeReport, newReport } from "../lib/report.mjs";
import { proxiedAddress, splitAddress } from "../lib/fault-proxy.mjs";
import { CELLS, CELL_REGISTRY, HARNESS_PLANS, KEY_ACCOUNT_HARNESSES, cellFilter, cellRunner, cellsFor, classifyHarnesses, findWarmProcesses, planFor } from "../lanes/lane2-live-harnesses.mjs";

const E2E = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BIN = join(E2E, "bin/pill-e2e.mjs");

const ORIGINAL = ["signIn", "model", "reasoning", "thinking", "compaction", "tools", "steer", "queue", "interrupt", "editRerun", "isolation"];
const RELIABILITY = ["freshStartAndCompletion", "multiTurnResume", "largeToolAndBinary", "concurrentMcp", "modelSwitchAndGating", "crashRecovery", "idleReaper", "faultInjection"];

test("pi is a first-class harness: in HARNESSES, --harness pi, and --harness all", () => {
  assert.ok(HARNESSES.includes("pi"));
  for (const h of ["antigravity", "claude-code", "codex", "opencode", "muse", "pi"]) assert.ok(HARNESSES.includes(h), h);
  assert.deepEqual(parseArgs(["--live", "--harness", "pi"]).harnesses, ["pi"]);
  assert.ok(parseArgs(["--live", "--harness", "all"]).harnesses.includes("pi"));
  assert.deepEqual(Object.keys(HARNESS_PLANS).sort(), [...HARNESSES].sort(), "every harness has a plan");
  assert.equal(HARNESS_PLANS.pi.display, "Pi");
  assert.equal(HARNESS_PLANS.pi.program, "pi");
});

test("Pi's real home is guarded and its environment scrubbed like the others'", () => {
  assert.ok(HARNESS_HOME_DIRS.includes(".pi"));
  assert.ok(protectedRoots("/h").some((r) => r.endsWith("/.pi")));
  assert.ok(SCRUBBED_ENV_PREFIXES.includes("PI_"));
  assert.deepEqual(HARNESS_PLANS.pi.realDirs, [".pi"]);
});

test("the cells: the original eleven first, in order, then failover and every reliability cell", () => {
  assert.deepEqual(CELLS.slice(0, ORIGINAL.length), ORIGINAL);
  for (const c of ["failover", ...RELIABILITY]) assert.ok(CELLS.includes(c), c);
  assert.equal(new Set(CELLS).size, CELLS.length, "no cell twice");
});

test("every cell is registered with a title, the failure it guards and where it applies", () => {
  for (const c of CELLS) {
    const r = CELL_REGISTRY[c];
    assert.ok(r, c);
    assert.ok(typeof r.title === "string" && r.title.length > 5, c);
    assert.ok(typeof r.guards === "string" && r.guards.length > 5, c);
    assert.ok(r.harnesses === "all" || (Array.isArray(r.harnesses) && r.harnesses.every((h) => HARNESSES.includes(h))), c);
  }
  assert.match(CELL_REGISTRY.freshStartAndCompletion.guards, /10-min|post-text/);
  assert.match(CELL_REGISTRY.faultInjection.guards, /502/);
});

test("failover applies to Antigravity alone; faultInjection to key-account harnesses; the other reliability cells to all", () => {
  assert.ok(cellsFor("antigravity").includes("failover"));
  for (const h of HARNESSES.filter((h) => h !== "antigravity")) assert.ok(!cellsFor(h).includes("failover"), h);
  // The proxy can stand only in front of an address the lane can change: never a sign-in account.
  assert.deepEqual([...KEY_ACCOUNT_HARNESSES].sort(), ["claude-code", "codex", "opencode", "pi"]);
  for (const h of ["antigravity", "muse"]) assert.ok(!cellsFor(h).includes("faultInjection"), h);
  for (const h of KEY_ACCOUNT_HARNESSES) assert.ok(cellsFor(h).includes("faultInjection"), h);
  for (const h of HARNESSES) for (const c of RELIABILITY.filter((c) => c !== "faultInjection")) assert.ok(cellsFor(h).includes(c), `${h} ${c}`);
});

test("the fault proxy fronts every key-account harness's address without doubling its path", () => {
  // Codex's /v1: the proxy forwards to the origin, the account keeps /v1, so
  // the gateway's /v1/responses reaches https://api.openai.com/v1/responses.
  const codex = splitAddress(HARNESS_PLANS.codex.address);
  assert.deepEqual(codex, { upstream: "https://api.openai.com", path: "/v1" });
  assert.equal(new URL("/v1/responses", codex.upstream).href, "https://api.openai.com/v1/responses");
  assert.equal(proxiedAddress("http://127.0.0.1:4000", codex.path), "http://127.0.0.1:4000/v1");
  for (const h of KEY_ACCOUNT_HARNESSES) {
    const { upstream, path } = splitAddress(planFor(h, {}).address);
    assert.equal(new URL(upstream).pathname, "/", h);
    assert.ok(!path.endsWith("/"), h);
  }
  // An _ADDRESS with a path splits the same way.
  assert.deepEqual(splitAddress(planFor("pi", { PILL_E2E_PI_ADDRESS: "https://example.com/v1" }).address), { upstream: "https://example.com", path: "/v1" });
});

test("PILL_E2E_CELLS picks cells, and refuses a cell that does not exist", () => {
  assert.equal(cellFilter(undefined), null);
  assert.equal(cellFilter(""), null);
  assert.deepEqual(cellFilter("model, faultInjection"), ["model", "faultInjection"]);
  assert.throws(() => cellFilter("model,nope"), /unknown cell\(s\) nope/);
});

test("config-gated skips are expected under --strict; an uninstalled harness only for Pi", () => {
  for (const s of ["skipped_no_idle_override", "skipped_no_second_model", "skipped_not_selected"]) assert.equal(expectedSkip(s, { live: true }), true, s);
  assert.equal(expectedSkip("skipped_harness_not_installed", { live: true, harness: "pi" }), true);
  assert.equal(expectedSkip("skipped_harness_not_installed", { live: true, harness: "codex" }), false);
  assert.equal(expectedSkip("skipped_no_warm_process", { live: true }), false);
  // A --live --strict report: Pi not installed, a cell off by configuration: still a pass.
  const r = newReport({ runId: "t", mode: "live", plan: { lanes: [2], live: true, strict: true }, environment: {} });
  r.lanes.push({ id: 2, name: "Live-account harness matrix", status: "pass", checks: [{ name: "harness:pi", status: "skipped_harness_not_installed" }, { name: "harness:codex", status: "pass" }] });
  r.harnesses.push({ id: "pi", status: "skipped_harness_not_installed", cells: {} }, { id: "codex", status: "pass", cells: { model: "pass", idleReaper: "skipped_no_idle_override", modelSwitchAndGating: "skipped_no_second_model" } });
  r.isolationProof = { pass: true };
  finalizeReport(r, { strict: true });
  assert.deepEqual(r.summary.unexpectedSkips, []);
  assert.equal(r.overallPass, true);
});

test("no fixture account is an expected skip for optional Pi alone, never for a required harness", () => {
  assert.equal(expectedSkip("skipped_no_fixture_account", { live: true, harness: "pi" }), true);
  for (const h of HARNESSES.filter((x) => x !== "pi")) assert.equal(expectedSkip("skipped_no_fixture_account", { live: true, harness: h }), false, h);
  assert.equal(expectedSkip("skipped_no_fixture_account", { live: true }), false);
  // A --live --strict report: Pi installed but with no fixture account is still a pass ...
  const strictReport = (rows, checks) => {
    const r = newReport({ runId: "t", mode: "live", plan: { lanes: [2], live: true, strict: true }, environment: {} });
    r.lanes.push({ id: 2, name: "Live-account harness matrix", status: "pass", checks });
    r.harnesses.push(...rows);
    r.isolationProof = { pass: true };
    return finalizeReport(r, { strict: true });
  };
  const pi = strictReport([{ id: "pi", status: "skipped_no_fixture_account", cells: {} }], [{ name: "harness:pi", status: "skipped_no_fixture_account" }]);
  assert.deepEqual(pi.summary.unexpectedSkips, []);
  assert.equal(pi.overallPass, true);
  // ... but a required harness without one fails --strict, on its row and its lane check.
  const codex = strictReport([{ id: "codex", status: "skipped_no_fixture_account", cells: {} }], [{ name: "harness:codex", status: "skipped_no_fixture_account" }]);
  assert.deepEqual(codex.summary.unexpectedSkips.map((u) => u.where).sort(), ["harness codex", "lane 2"]);
  assert.equal(codex.overallPass, false);
});

test("a harness's row never holds a cell outside cellsFor: Antigravity and Muse pass --live --strict", async () => {
  // Every cell offered to every harness, each answering as it would live: faultInjection as the
  // sign-in path once did (skipped_address_not_overridable), failover as a non-Antigravity would.
  const rows = [];
  for (const h of HARNESSES) {
    const cells = {};
    const errors = [];
    const ran = [];
    const cell = cellRunner(h, { cells, errors, budget: { only: null } });
    for (const k of CELLS) {
      await cell(k, async () => {
        ran.push(k);
        if (k === "faultInjection" && HARNESS_PLANS[h].kind === "sign_in") return "skipped_address_not_overridable";
        if (k === "failover" && h !== "antigravity") return "skipped_not_antigravity";
        return true;
      });
    }
    assert.deepEqual(ran, cellsFor(h), `${h}: only its own cells run, in order`);
    assert.deepEqual(Object.keys(cells), cellsFor(h), `${h}: only its own cells recorded`);
    assert.ok(Object.values(cells).every((v) => v === "pass"), `${h}: ${JSON.stringify(cells)}`);
    assert.deepEqual(errors, []);
    rows.push({ id: h, status: "pass", cells });
  }
  for (const h of ["antigravity", "muse"]) {
    const row = rows.find((r) => r.id === h);
    assert.equal("faultInjection" in row.cells, false, h);
    for (const k of Object.keys(row.cells)) assert.ok(cellsFor(h).includes(k), `${h}: ${k}`);
  }
  const r = newReport({ runId: "t", mode: "live", plan: { lanes: [2], live: true, strict: true }, environment: {} });
  r.lanes.push({ id: 2, name: "Live-account harness matrix", status: "pass", checks: HARNESSES.map((h) => ({ name: `harness:${h}`, status: "pass" })) });
  r.harnesses.push(...rows);
  r.isolationProof = { pass: true };
  finalizeReport(r, { strict: true });
  assert.deepEqual(r.summary.unexpectedSkips, []);
  assert.equal(r.overallPass, true);
});

test("the cell runner still records not-selected, over-budget and failed cells that apply", async () => {
  const cells = {};
  const errors = [];
  const cell = cellRunner("codex", { cells, errors, budget: { only: ["model"] } });
  await cell("signIn", async () => true);
  await cell("model", async () => {
    throw new Error("no answer");
  });
  await cell("tools", async () => true);
  await cell("failover", async () => true);
  assert.deepEqual(cells, { signIn: "pass", model: "fail", tools: "skipped_not_selected" });
  assert.deepEqual(errors, ["model: no answer"]);
  const over = {};
  await cellRunner("muse", { cells: over, errors: [], over: () => true })("model", async () => true);
  assert.deepEqual(over, { model: "skipped_budget" });
});

test("a harness's address and format can be pointed elsewhere from the environment", () => {
  const p = planFor("pi", { PILL_E2E_PI_FORMAT: "openai", PILL_E2E_PI_ADDRESS: "https://example.com/v1" });
  assert.equal(p.format, "openai");
  assert.equal(p.address, "https://example.com/v1");
  assert.equal(planFor("pi", {}).address, HARNESS_PLANS.pi.address);
});

test("a harness without its program, or without a fixture account, is skipped by name, never failed", () => {
  const slots = (found) => ({ found, toJSON: () => ({ found }) });
  const prepared = [
    { h: "pi", p: HARNESS_PLANS.pi, program: null, slots: slots(["credential"]) },
    { h: "codex", p: HARNESS_PLANS.codex, program: "/usr/bin/codex", slots: slots([]) },
    { h: "claude-code", p: HARNESS_PLANS["claude-code"], program: "/usr/bin/claude", slots: slots(["credential"]) },
  ];
  const { runnable, skipped } = classifyHarnesses(prepared);
  assert.deepEqual(runnable.map((x) => x.h), ["claude-code"]);
  assert.deepEqual(skipped.map((s) => [s.x.h, s.status]), [
    ["pi", "skipped_harness_not_installed"],
    ["codex", "skipped_no_fixture_account"],
  ]);
  assert.match(skipped[1].detail, /PILL_E2E_CODEX_CREDENTIAL/);
});

test("findWarmProcesses finds nothing that is not this run's", async () => {
  // A program name nothing runs, and a sandbox root nothing has in its environment.
  assert.deepEqual(await findWarmProcesses("pill-e2e-no-such-program", "/nonexistent/sandbox"), []);
  // `node` runs (this test), but not under that sandbox: never a match.
  assert.deepEqual(await findWarmProcesses("node", "/nonexistent/sandbox-root-xyz"), []);
});

function cli(args, env = {}) {
  const out = mkdtempSync(join(tmpdir(), "pill-e2e-l2-out-"));
  const home = mkdtempSync(join(tmpdir(), "pill-e2e-l2-home-"));
  try {
    for (const d of [".claude", ".codex", ".gemini", ".config/opencode", ".config/muse", ".pi"]) mkdirSync(join(home, d), { recursive: true });
    const r = spawnSync(process.execPath, [BIN, ...args, "--out", out], { encoding: "utf8", env: { ...process.env, PILL_E2E_REAL_HOME: home, PILL_E2E_KEYCHAIN: "0", ...env }, timeout: 300_000 });
    const reportPath = join(out, "report.json");
    return { ...r, report: existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, "utf8")) : null };
  } finally {
    rmSync(out, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
}

test("--dry-run --live --harness pi plans Pi with every cell that applies to it", () => {
  const r = cli(["--dry-run", "--live", "--lane", "2", "--harness", "pi"]);
  assert.equal(r.status, 0, r.stderr);
  const lane2 = r.report.lanes.find((l) => l.id === 2);
  const pi = lane2.checks.find((c) => c.name === "harness:pi");
  assert.ok(pi, JSON.stringify(lane2.checks.map((c) => c.name)));
  const said = JSON.stringify(pi);
  for (const c of cellsFor("pi")) assert.ok(said.includes(c), c);
  assert.ok(lane2.checks.some((c) => c.name === "reliability-cells"));
});

test("--dry-run --live --harness all plans all six harnesses", () => {
  const r = cli(["--dry-run", "--live", "--lane", "2", "--harness", "all"]);
  assert.equal(r.status, 0, r.stderr);
  const lane2 = r.report.lanes.find((l) => l.id === 2);
  assert.deepEqual(lane2.checks.filter((c) => c.name.startsWith("harness:")).map((c) => c.name).sort(), HARNESSES.map((h) => `harness:${h}`).sort());
});
