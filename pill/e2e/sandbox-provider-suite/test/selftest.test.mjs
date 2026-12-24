// The harness proved end to end against the bundled mock, at $0: the whole
// self-test, fault injection caught (a leaked secret, a billable orphan, a
// failing destroy recovered by the sweep), SIGINT still sweeping, the guard
// refusing bad input, a --live run (the mock standing in for a real
// provider) whose key never reaches argv or any output. With a pill-hub
// build (PILL_E2E_BIN_DIR), the hub-level checks too.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { spawnSync } from "node:child_process";
import { copyFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createSecretBox, secretHeader } from "../lib/secrets.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const BIN = resolve(here, "../bin/sandbox-provider-suite.mjs");
const MOCK = resolve(here, "../mock/pill-sandbox-mock.mjs");
const HUB_BUILD = process.env.PILL_E2E_BIN_DIR && existsSync(join(process.env.PILL_E2E_BIN_DIR, "pill-hub")) ? process.env.PILL_E2E_BIN_DIR : null;
const PILL_HUB_FOR_TESTS = HUB_BUILD;

function suite(args, { env = {}, signalAfterMs = null, signalWhen = /\[2\] Heavy jobs/, signal = "SIGINT", timeoutMs = 600_000 } = {}) {
  const out = mkdtempSync(join(tmpdir(), "pill-spsuite-test-out-"));
  return new Promise((res) => {
    const child = spawn(process.execPath, [BIN, "--out", out, ...args], { env: { ...process.env, PILL_E2E_BIN_DIR: "", ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const t = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    if (signalAfterMs !== null) {
      // Signal once the categories are under way (a sandbox is being made).
      const poll = setInterval(() => {
        if (signalWhen.test(stderr)) {
          clearInterval(poll);
          setTimeout(() => child.kill(signal), signalAfterMs);
        }
      }, 50);
    }
    child.on("close", (code) => {
      clearTimeout(t);
      const file = join(out, "scorecard.json");
      const card = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
      const md = existsSync(join(out, "scorecard.md")) ? readFileSync(join(out, "scorecard.md"), "utf8") : "";
      res({ code, stdout, stderr, card, md, out, raw: card ? readFileSync(file, "utf8") : "" });
    });
  });
}

const check = (card, cat, name) => card.categories.find((c) => c.id === cat)?.checks.find((k) => k.name === name);
const MOCK_CRED = /mock-(fail-)?cred-[0-9a-f]{24,}/;

test("the mock self-test passes every category, sweeps clean, and writes no secret", { timeout: 600_000 }, async () => {
  const r = await suite(["--self-test", "--hub", "off"]);
  assert.equal(r.code, 0, r.stderr.slice(-3000));
  assert.equal(r.card.overallPass, true);
  assert.equal(r.card.categories.length, 8);
  for (const c of r.card.categories.slice(0, 7)) assert.ok(["pass", "pass_with_skips"].includes(c.status), `${c.id} ${c.status}`);
  assert.equal(r.card.sweep.length, 2);
  assert.ok(r.card.sweep.every((s) => s.ok && s.sandboxes.remaining.length === 0 && s.warm.remaining.length === 0));
  assert.equal(r.card.secretAudit.leaks.length, 0);
  assert.ok(!MOCK_CRED.test(r.raw + r.md + r.stdout + r.stderr), "the mock's key appears nowhere");
  assert.ok(r.md.includes("## Orphan sweep"));
  for (const c of r.card.categories) for (const k of c.checks) if (k.status === "skip") assert.ok(k.reason, `${c.id}.${k.name} skipped without a reason`);
  // The run's folder is gone; nothing of it was left in the temp folder.
  assert.ok(!readdirSync(tmpdir()).some((d) => d.startsWith(`pill-spsuite-${r.card.runId}-`)), "the run folder was removed");
});

test("a plugin that prints its key back is caught, and the report shows it redacted", { timeout: 300_000 }, async () => {
  const r = await suite(["--self-test", "--hub", "off", "--scenarios", "1", "--mock-faults", '{"leak_secret":"stderr"}']);
  assert.equal(r.code, 1);
  assert.equal(check(r.card, 1, "secret-non-leak").status, "fail");
  assert.ok(r.card.secretAudit.leaks.length > 0);
  assert.ok(!MOCK_CRED.test(r.raw + r.md + r.stdout + r.stderr), "the leaked key is redacted everywhere the suite writes");
});

test("a sandbox the provider will not destroy is a billable orphan: the sweep fails loudly", { timeout: 300_000 }, async () => {
  const r = await suite(["--self-test", "--hub", "off", "--scenarios", "2", "--mock-faults", '{"destroy_fail":true}']);
  assert.equal(r.code, 1);
  const s = r.card.sweep.find((x) => x.plugin === "mock");
  assert.equal(s.ok, false);
  assert.ok(s.sandboxes.remaining.length >= 1, JSON.stringify(s));
  assert.match(r.stderr, /ORPHANS at mock/);
  assert.match(r.md, /ORPHANS:/);
});

test("a sandbox a category failed to destroy is found by its prefix and destroyed by the sweep", { timeout: 300_000 }, async () => {
  const r = await suite(["--self-test", "--hub", "off", "--scenarios", "3", "--mock-faults", '{"destroy_fail_times":1}']);
  const s = r.card.sweep.find((x) => x.plugin === "mock");
  assert.equal(s.ok, true, JSON.stringify(s));
  assert.ok(s.sandboxes.found.length >= 1 && s.sandboxes.destroyed.length >= 1, JSON.stringify(s));
  assert.equal(s.sandboxes.remaining.length, 0);
  assert.equal(r.code, 0, r.stderr.slice(-2000));
});

test("SIGINT mid-run: the categories stop, the sweep still runs, exit 130", { timeout: 300_000 }, async () => {
  const r = await suite(["--self-test", "--hub", "off", "--scenarios", "2,7"], { signalAfterMs: 1500 });
  assert.equal(r.code, 130, r.stderr.slice(-2000));
  assert.equal(r.card.aborted, "SIGINT");
  assert.equal(r.card.overallPass, false);
  assert.ok(r.card.sweep.length === 2 && r.card.sweep.every((s) => s.ok), JSON.stringify(r.card.sweep));
  assert.match(r.stderr, /then the orphan sweep runs/);
  assert.ok(r.card.categories.find((c) => c.id === 2).checks.some((k) => k.reason === "aborted"), "no check starts once the run is aborting");
});

test("SIGTERM mid-run sweeps too, exit 143", { timeout: 300_000 }, async () => {
  const r = await suite(["--self-test", "--hub", "off", "--scenarios", "2"], { signalAfterMs: 1000, signal: "SIGTERM" });
  assert.equal(r.code, 143, r.stderr.slice(-2000));
  assert.ok(r.card.sweep.every((s) => s.ok));
});

test("the guard: a real data folder, a secret flag, a missing key variable are refused (exit 2)", { timeout: 60_000 }, async () => {
  for (const args of [
    ["--data-dir", homedir()],
    ["--data-dir", join(homedir(), ".pill")],
    ["--data-dir", "/"],
    ["--credential", "sk-should-never-print"],
    ["--live", "--plugin", MOCK, "--credential-env", "PILL_SUITE_UNSET_VARIABLE_X"],
  ]) {
    const r = await suite(args, { timeoutMs: 30_000 });
    assert.equal(r.code, 2, `${args.join(" ")}: ${r.stderr}`);
    assert.ok(!r.stderr.includes("sk-should-never-print"));
  }
});

test("--live against a provider (the mock standing in): the key comes from its variable and is never shown", { timeout: 600_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "pill-spsuite-test-provider-"));
  const program = join(dir, "pill-sandbox-standin");
  copyFileSync(MOCK, program);
  chmodSync(program, 0o755);
  const key = `live-key-${Math.random().toString(36).slice(2)}-${Date.now()}`;
  try {
    const r = await suite(["--live", "--plugin", program, "--provider-id", "standin.example", "--credential-env", "STANDIN_TEST_KEY", "--hub", "off", "--scenarios", "1,2,5"], { env: { STANDIN_TEST_KEY: key } });
    assert.equal(r.code, 0, r.stderr.slice(-3000));
    assert.equal(r.card.mode, "live");
    assert.equal(r.card.providerId, "standin.example");
    assert.ok(!(r.raw + r.md + r.stdout + r.stderr).includes(key), "the key appears in no output");
    // The provider's own call log (options only) never saw the key on a command line.
    const calls = readFileSync(join(dir, "mock-state", "calls.log"), "utf8");
    assert.ok(!calls.includes(key));
    assert.ok(calls.split("\n").filter(Boolean).every((l) => !JSON.parse(l).args.some((a) => a.includes("live-key-"))));
    // Its sandboxes: none left.
    const boxes = existsSync(join(dir, "mock-state", "boxes")) ? readdirSync(join(dir, "mock-state", "boxes")) : [];
    assert.deepEqual(boxes, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--cat3-harness off, or no hub: the harness checks skip (never fail), each with its reason", { timeout: 300_000 }, async () => {
  const r = await suite(["--self-test", "--hub", "off", "--scenarios", "3", "--cat3-harness", "off"]);
  assert.equal(r.code, 0, r.stderr.slice(-2000));
  for (const name of ["hub-harness-turn-streams", "hub-mid-turn-steer", "hub-mcp-round-trip", "hub-git-clone-branch-push"]) {
    assert.equal(check(r.card, 3, name)?.status, "skip", name);
  }
  // With no hub, needHub's own reason comes first; with one, `needs_live_harness` (an expected skip).
  for (const k of r.card.categories.find((c) => c.id === 3).checks) assert.ok(k.status !== "fail" && (k.status !== "skip" || k.reason), `${k.name} ${k.status} ${k.reason}`);
  assert.ok(r.card.categories.find((c) => c.id === 3).checks.some((k) => k.name === "git-round-trip-in-sandbox" && k.status === "pass"), "the plugin-direct checks still run");
});

test("a --plugin run without --live is static: no sandbox is made", { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "pill-spsuite-test-static-"));
  const program = join(dir, "pill-sandbox-standin");
  copyFileSync(MOCK, program);
  chmodSync(program, 0o755);
  try {
    const r = await suite(["--plugin", program, "--hub", "off"]);
    assert.equal(r.code, 0, r.stderr.slice(-2000));
    assert.equal(r.card.mode, "static");
    const calls = readFileSync(join(dir, "mock-state", "calls.log"), "utf8");
    assert.ok(!calls.split("\n").filter(Boolean).some((l) => JSON.parse(l).cmd === "create"), "a static run made a sandbox");
    assert.equal(check(r.card, 1, "lifecycle").reason, "static_only");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("with a pill-hub build: the isolated test hub runs the hub-level checks", { timeout: 1_800_000, skip: HUB_BUILD ? false : "no pill-hub build (set PILL_E2E_BIN_DIR)" }, async () => {
  const r = await suite(["--self-test", "--hub", "required"], { env: { PILL_E2E_BIN_DIR: HUB_BUILD }, timeoutMs: 1_700_000 });
  process.stderr.write(r.md);
  assert.equal(check(r.card, 8, "isolated-test-hub-boot").status, "pass", r.stderr.slice(-3000));
  assert.equal(check(r.card, 1, "hub-plugin-test").status, "pass", JSON.stringify(check(r.card, 1, "hub-plugin-test")));
  // SP-0b's hub is seen as SP-0b (its sizing fields are out of the update schema, in job.start's): size and GPU bounds run.
  assert.equal(check(r.card, 2, "hub-max-size-and-gpu").status, "pass", JSON.stringify(check(r.card, 2, "hub-max-size-and-gpu")));
  // Category 3 on the scripted ACP agent (the mock's default, $0): the hub dials the mock's TLS edge, the turn runs
  // in the sandbox, a steer lands mid-turn, Pill MCP round-trips, and the hub pushes the sandbox's branch.
  for (const name of ["hub-thread-turn-in-sandbox", "hub-harness-turn-streams", "hub-mid-turn-steer", "hub-mcp-round-trip", "hub-git-clone-branch-push"]) {
    assert.equal(check(r.card, 3, name)?.status, "pass", `${name}: ${JSON.stringify(check(r.card, 3, name))}`);
  }
  assert.ok(!r.raw.includes("needs_live_harness") && !r.raw.includes("mock_endpoint_not_https"), "category 3 skips nothing for want of a harness or https");
  assert.ok(!/pill-e2e-forge-[0-9a-f]{36}/.test(r.raw + r.md + r.stdout + r.stderr), "the forge's key appears nowhere");
  assert.ok(r.card.sweep.every((s) => s.ok), JSON.stringify(r.card.sweep));
  assert.ok(!MOCK_CRED.test(r.raw + r.md + r.stdout + r.stderr));
  assert.equal(r.code, 0, r.md);
});

// ---------------------------------------------------------------- Step 4: Review 1's repros, as tests

/** A copy of the mock standing in for a real provider, its state and fault knobs beside it. */
function standIn(faults = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pill-spsuite-test-provider-"));
  const program = join(dir, "pill-sandbox-standin");
  copyFileSync(MOCK, program);
  chmodSync(program, 0o755);
  mkdirSync(join(dir, "mock-state"), { recursive: true });
  writeFileSync(join(dir, "mock-state", "faults.json"), JSON.stringify(faults));
  const key = `standin-key-${Math.random().toString(36).slice(2)}${Date.now()}`;
  const calls = () =>
    existsSync(join(dir, "mock-state", "calls.log"))
      ? readFileSync(join(dir, "mock-state", "calls.log"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
      : [];
  const boxes = () => (existsSync(join(dir, "mock-state", "boxes")) ? readdirSync(join(dir, "mock-state", "boxes")) : []);
  /** A sandbox made at the provider by someone else (an engineer's own `plugin test --live`, say). */
  const premade = (thread) => {
    const r = spawnSync(program, ["create", "--image", "default", "--thread", thread], { env: { PATH: process.env.PATH, PILL_SANDBOX_CREDENTIAL: key }, encoding: "utf8" });
    return JSON.parse(r.stdout.trim().split("\n").pop()).id;
  };
  return { dir, program, key, calls, boxes, premade, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("R1: SIGINT while a slow create is in flight: it settles, nothing is left at the provider, the cut category is aborted", { timeout: 300_000 }, async () => {
  const r = await suite(["--self-test", "--hub", "off", "--keep", "--scenarios", "1", "--mock-faults", '{"slow_create_ms":4000}'], { signalWhen: /1\.errors-json/, signalAfterMs: 1200 });
  const root = r.card?.environment?.runFolder;
  try {
    assert.equal(r.code, 130, r.stderr.slice(-2000));
    const state = join(root, "plugins", "mock", "mock-state");
    const calls = readFileSync(join(state, "calls.log"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    assert.ok(calls.some((c) => c.cmd === "create" && c.args.some((a) => a.endsWith("c1-lifecycle"))), "the create was in flight");
    const boxes = existsSync(join(state, "boxes")) ? readdirSync(join(state, "boxes")) : [];
    assert.deepEqual(boxes, [], "no sandbox is left at the provider");
    const s = r.card.sweep.find((x) => x.plugin === "mock");
    assert.equal(s.ok, true, JSON.stringify(s));
    assert.ok(["aborted", "fail"].includes(r.card.categories[0].status), r.card.categories[0].status);
    assert.notEqual(r.card.overallPass, true);
  } finally {
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

test("R1: SIGINT mid-create with the category's own destroy failing: the sweep destroys the settled create", { timeout: 300_000 }, async () => {
  const r = await suite(["--self-test", "--hub", "off", "--keep", "--scenarios", "1", "--mock-faults", '{"slow_create_ms":4000,"destroy_fail_times":2}'], { signalWhen: /1\.errors-json/, signalAfterMs: 1200 });
  const root = r.card?.environment?.runFolder;
  try {
    assert.equal(r.code, 130, r.stderr.slice(-2000));
    const s = r.card.sweep.find((x) => x.plugin === "mock");
    assert.ok(s.sandboxes.destroyed.length >= 1, JSON.stringify(s));
    assert.equal(s.ok, true, JSON.stringify(s));
    const boxes = existsSync(join(root, "plugins", "mock", "mock-state", "boxes")) ? readdirSync(join(root, "plugins", "mock", "mock-state", "boxes")) : [];
    assert.deepEqual(boxes, []);
  } finally {
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

test("R2 + P1-1: a static run with a key makes, wakes and destroys nothing, and a pre-existing pill-conformance sandbox survives", { timeout: 300_000 }, async () => {
  const p = standIn();
  try {
    const theirs = p.premade("pill-conformance");
    const before = p.calls().length;
    const r = await suite(["--plugin", p.program, "--credential-env", "STANDIN_KEY", "--hub", "off"], { env: { STANDIN_KEY: p.key } });
    assert.equal(r.code, 0, r.stderr.slice(-2000));
    assert.equal(r.card.mode, "static");
    const mine = p.calls().slice(before);
    for (const verb of ["create", "resume", "destroy", "stop", "kill"]) assert.ok(!mine.some((c) => c.cmd === verb && !c.args.some((a) => a.includes("-missing") || a === "-bad id" || a.includes("-none"))), `a static run sent ${verb}`);
    assert.ok(!mine.some((c) => c.cmd === "warm" && ["save", "delete"].includes(c.args[0])));
    assert.ok(p.boxes().includes(theirs), "the other run's pill-conformance sandbox is still there");
    assert.ok(r.card.sweep.every((s) => s.verifyOnly));
    assert.ok(!(r.raw + r.md + r.stdout + r.stderr).includes(p.key));
  } finally {
    p.cleanup();
  }
});

test("P1-3: a live run whose baseline list fails leaves a pre-existing pill-conformance sandbox alone", { timeout: 300_000 }, async () => {
  const p = standIn({ list_fail_times: 1 });
  try {
    const theirs = p.premade("pill-conformance");
    // The premade create read no list; the run's first list (its baseline) fails.
    const r = await suite(["--live", "--plugin", p.program, "--credential-env", "STANDIN_KEY", "--hub", PILL_HUB_FOR_TESTS ? "required" : "off", "--scenarios", "1"], { env: { STANDIN_KEY: p.key, PILL_E2E_BIN_DIR: PILL_HUB_FOR_TESTS ?? "" } });
    assert.ok(p.boxes().includes(theirs), `a sandbox the run did not make was destroyed: ${r.stderr.slice(-1500)}`);
    assert.ok(!(r.raw + r.md + r.stdout + r.stderr).includes(p.key));
  } finally {
    p.cleanup();
  }
});

test("P2-1: a provider list that cannot be read makes the sweep unverified (never ok)", { timeout: 300_000 }, async () => {
  const r = await suite(["--self-test", "--hub", "off", "--scenarios", "3", "--mock-faults", '{"list_fail":true}']);
  assert.equal(r.code, 1);
  const s = r.card.sweep.find((x) => x.plugin === "mock");
  assert.equal(s.ok, false);
  assert.ok(s.unverified.length >= 1, JSON.stringify(s));
  assert.match(r.stderr, /UNVERIFIED at mock/);
});

test("P2-1: without owning_thread, the ledger still finds what a category failed to destroy", { timeout: 300_000 }, async () => {
  const r = await suite(["--self-test", "--hub", "off", "--scenarios", "3", "--mock-faults", '{"no_owning_thread":true,"destroy_fail_times":1}']);
  const s = r.card.sweep.find((x) => x.plugin === "mock");
  assert.equal(s.ok, true, JSON.stringify(s));
  assert.ok(s.sandboxes.destroyed.length >= 1);
  assert.equal(r.code, 0, r.stderr.slice(-2000));
});

test("P2-3 trailing: an answer followed by a log line is no answer (the hub reads the last line alone)", { timeout: 120_000 }, async () => {
  const r = await suite(["--self-test", "--hub", "off", "--scenarios", "1", "--mock-faults", '{"trailing_log":true}']);
  assert.equal(r.code, 1);
  assert.equal(check(r.card, 1, "describe").status, "fail");
});

test("P1-1 with a hub build: a static run with a key registers no key and creates nothing through the hub", { timeout: 1_200_000, skip: PILL_HUB_FOR_TESTS ? false : "no pill-hub build (set PILL_E2E_BIN_DIR)" }, async () => {
  const p = standIn();
  try {
    const r = await suite(["--plugin", p.program, "--credential-env", "STANDIN_KEY", "--hub", "required"], { env: { STANDIN_KEY: p.key, PILL_E2E_BIN_DIR: PILL_HUB_FOR_TESTS } });
    assert.equal(check(r.card, 8, "isolated-test-hub-boot").status, "pass", r.stderr.slice(-3000));
    // Forced-error probes on ids that are not there (`<prefix>-missing`) are no spend; anything else is.
    const real = p.calls().filter((c) => !c.args.some((a) => a.includes("-missing") || a === "-bad id" || a.includes("-none")));
    const verbs = real.map((c) => (c.cmd === "warm" ? `warm ${c.args[0]}` : c.cmd));
    for (const v of ["create", "resume", "warm save", "destroy", "stop", "kill"]) assert.ok(!verbs.includes(v), `${v} was called in a static run: ${verbs.join(",")}`);
    assert.equal(check(r.card, 4, "hub-stop-wake").reason, "static_only");
    for (const name of ["hub-job-start-sandbox", "hub-max-size-and-gpu"]) assert.equal(check(r.card, 2, name).reason, "static_only", name);
    assert.ok(!(r.raw + r.md + r.stdout + r.stderr).includes(p.key));
    assert.equal(r.code, 0, r.md);
  } finally {
    p.cleanup();
  }
});

// ---------------------------------------------------------------- Step 4b: Review 2's repros, as tests

test("P2-C: the run's own --deadline-s stops it and still sweeps: 0 left, exit 1", { timeout: 300_000 }, async () => {
  const r = await suite(["--self-test", "--hub", "off", "--keep", "--deadline-s", "4", "--scenarios", "2,3"]);
  const root = r.card?.environment?.runFolder;
  try {
    assert.equal(r.code, 1, r.stderr.slice(-2000));
    assert.equal(r.card.aborted, "deadline");
    assert.match(r.stderr, /deadline \(--deadline-s 4\) is reached/);
    assert.ok(r.card.sweep.length === 2 && r.card.sweep.every((s) => s.ok), JSON.stringify(r.card.sweep));
    const boxes = existsSync(join(root, "plugins", "mock", "mock-state", "boxes")) ? readdirSync(join(root, "plugins", "mock", "mock-state", "boxes")) : [];
    assert.deepEqual(boxes, [], "nothing left at the provider");
  } finally {
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

test("P2-C: --sweep-only --run-id destroys a killed run's sandboxes and warm bases by its prefix, and nothing else", { timeout: 120_000 }, async () => {
  const p = standIn();
  try {
    const a = p.premade("pill-e2e-abcd1234-c2-jobs");
    const b = p.premade("pill-e2e-abcd1234-c7-burst-0");
    const other = p.premade("pill-e2e-zzzz9999-c2-jobs");
    // RN-A: a longer run id that starts with this one is another run's.
    const longer = p.premade("pill-e2e-abcd12345-c2-jobs");
    const theirs = p.premade("pill-conformance");
    const saved = spawnSync(p.program, ["warm", "save", "--name", "pill-e2e-abcd1234-c5-base", "--", a], { env: { PATH: process.env.PATH, PILL_SANDBOX_CREDENTIAL: p.key }, encoding: "utf8" });
    assert.equal(saved.status, 0, saved.stdout);
    const r = await suite(["--sweep-only", "--run-id", "abcd1234", "--plugin", p.program, "--credential-env", "STANDIN_KEY"], { env: { STANDIN_KEY: p.key } });
    assert.equal(r.code, 0, r.stderr.slice(-2000));
    const left = p.boxes();
    assert.ok(!left.includes(a) && !left.includes(b), "the killed run's sandboxes are gone");
    assert.ok(left.includes(other) && left.includes(theirs), "another run's sandboxes are untouched");
    assert.ok(left.includes(longer), "RN-A: pill-e2e-abcd12345-… is not run abcd1234's");
    // RN-B: the sweep says hub-made thread sandboxes (thr_…) cannot be found by prefix alone.
    assert.ok(r.card.sweep[0].notes.some((n) => /thr_/.test(n) && /prefix alone/.test(n)), JSON.stringify(r.card.sweep[0].notes));
    assert.ok(r.card.notes.some((n) => /prefix alone/.test(n)));
    const warm = spawnSync(p.program, ["warm", "list"], { env: { PATH: process.env.PATH, PILL_SANDBOX_CREDENTIAL: p.key }, encoding: "utf8" });
    assert.ok(!warm.stdout.includes("pill-e2e-abcd1234-c5-base"), "its warm base is gone");
    assert.equal(r.card.sweep[0].ok, true);
    assert.ok(!(r.raw + r.stdout + r.stderr).includes(p.key));
  } finally {
    p.cleanup();
  }
});

test("P2-A with a hub build: plugin test --live's own sandbox is swept, another pill-conformance made after the baseline is not", { timeout: 1_200_000, skip: PILL_HUB_FOR_TESTS ? false : "no pill-hub build (set PILL_E2E_BIN_DIR)" }, async () => {
  const p = standIn({ twin_conformance: true });
  try {
    const r = await suite(["--live", "--plugin", p.program, "--credential-env", "STANDIN_KEY", "--hub", "required", "--scenarios", "1"], { env: { STANDIN_KEY: p.key, PILL_E2E_BIN_DIR: PILL_HUB_FOR_TESTS } });
    assert.equal(check(r.card, 1, "hub-plugin-test").status, "pass", JSON.stringify(check(r.card, 1, "hub-plugin-test")));
    const twins = readFileSync(join(p.dir, "mock-state", "twins"), "utf8").split("\n").filter(Boolean);
    assert.ok(twins.length >= 1, "the twin was made");
    for (const t of twins) assert.ok(p.boxes().includes(t), `another run's pill-conformance ${t} was destroyed`);
    assert.equal(r.code, 0, r.md);
  } finally {
    p.cleanup();
  }
});

test("P2-B with a hub build: without owning_thread, the thread's sandbox is found through the hub's list, or the sweep says unverified", { timeout: 1_200_000, skip: PILL_HUB_FOR_TESTS ? false : "no pill-hub build (set PILL_E2E_BIN_DIR)" }, async () => {
  const r = await suite(["--self-test", "--hub", "required", "--keep", "--scenarios", "3", "--mock-faults", '{"no_owning_thread":true}'], { env: { PILL_E2E_BIN_DIR: PILL_HUB_FOR_TESTS } });
  const root = r.card?.environment?.runFolder;
  try {
    const s = r.card.sweep.find((x) => x.plugin === "mock");
    const boxes = existsSync(join(root, "plugins", "mock", "mock-state", "boxes")) ? readdirSync(join(root, "plugins", "mock", "mock-state", "boxes")) : [];
    assert.ok(boxes.length === 0 || (s.ok === false && s.unverified.length > 0), `a silent orphan: boxes ${boxes.join(",")}, sweep ${JSON.stringify(s)}`);
    if (s.ok) assert.equal(r.code, 0, r.md);
  } finally {
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

test("X1: a made-up command may exit 2 unknown_command (or 3); an undeclared spec command must still exit 3", { timeout: 300_000 }, async () => {
  const r = await suite(["--self-test", "--hub", "off", "--scenarios", "1", "--mock-faults", '{"unknown_exit_2":true,"no_warm_bases":true}']);
  const c = check(r.card, 1, "undeclared-exit-3");
  assert.equal(c.status, "pass", JSON.stringify(c));
  assert.match(c.detail ?? JSON.stringify(c), /pill-e2e-frobnicate → exit 2 unknown_command/);
  const bad = await suite(["--self-test", "--hub", "off", "--scenarios", "1", "--mock-faults", '{"undeclared_ok":true,"no_warm_bases":true}']);
  assert.equal(check(bad.card, 1, "undeclared-exit-3").status, "fail");
});

test("a Free plan's GPU create answering payment_required passes the bounds and skips only the live GPU job", { timeout: 300_000 }, async () => {
  const r = await suite(["--self-test", "--hub", "off", "--scenarios", "2", "--mock-faults", '{"gpu_payment_required":true}']);
  const c = check(r.card, 2, "plugin-size-gpu-bounds");
  assert.equal(c.status, "pass", JSON.stringify(c));
  assert.match(JSON.stringify(c), /live GPU job skipped/);
  assert.match(JSON.stringify(c), /an unknown --gpu → invalid_input/);
  assert.match(JSON.stringify(c), /payment_required/);
});

test("a plan that holds one sandbox at a time skips (never fails) a check that needs a second while one is held", { timeout: 300_000 }, async () => {
  const r = await suite(["--self-test", "--hub", "off", "--scenarios", "4", "--mock-faults", '{"capacity":1}']);
  const c = check(r.card, 4, "destroyed-resume-recreates");
  assert.equal(c.status, "skip", JSON.stringify(c));
  assert.equal(c.reason, "not_supported_by_provider");
  assert.match(JSON.stringify(c), /capacity_exhausted while the run holds 1 other sandbox/);
  assert.ok(r.card.sweep.every((s) => s.ok), JSON.stringify(r.card.sweep));
});

test("an endpoint header's plain literal value (Daytona's skip-warning `true`) is not a secret; its token is, digits and all", () => {
  const box = createSecretBox();
  box.addEndpoint({ url: "https://8080-abc.proxy.example.com", headers: { "X-Daytona-Preview-Token": "tok-0123456789abcdef", "X-Daytona-Skip-Preview-Warning": "true", "X-Retry": "3" } });
  assert.equal(box.size, 1);
  // A header named as a secret keeps an all-digit value: redacted and caught.
  const digits = createSecretBox();
  digits.addEndpoint({ url: "https://8080-abc.proxy.example.com", headers: { "X-Preview-Token": "12345678901234", "X-Daytona-Skip-Preview-Warning": "true", "X-Retry": "3" } });
  assert.equal(digits.size, 1);
  assert.equal(digits.leaksAny("id 12345678901234"), true);
  assert.equal(digits.redact("id 12345678901234"), "id [redacted]");
  assert.equal(digits.leaksAny(JSON.stringify({ ok: true, retries: 3 })), false, "the exempt literals are no leak");
  assert.equal(box.leaksAny(JSON.stringify({ ok: true, n: 3 })), false, "a JSON boolean is no leak");
  assert.equal(box.leaksAny("token tok-0123456789abcdef"), true);
  assert.ok(!box.redact("tok-0123456789abcdef").includes("tok-0123456789abcdef"));
});

test("a word literal (true/false/null/yes/no/on/off) is never a secret, even under a secret-named header; digits there still are", () => {
  assert.equal(secretHeader("X-Auth-Required", "true"), false);
  for (const v of ["true", "FALSE", "null", "yes", "No", "on", "off"]) assert.equal(secretHeader("X-Preview-Token", v), false, v);
  assert.equal(secretHeader("X-Preview-Token", "12345678901234"), true, "digits under a secret name stay secret");
  assert.equal(secretHeader("X-Retry", "3"), false);
  assert.equal(secretHeader("X-Preview-Token", "tok-0123456789abcdef"), true);
  assert.equal(secretHeader("X-Other", "truer"), true, "only the whole word is exempt");
  const box = createSecretBox();
  box.addEndpoint({ url: "https://8080-abc.proxy.example.com", headers: { "X-Auth-Required": "true", "X-Session-Sticky": "on", "X-Preview-Token": "tok-0123456789abcdef" } });
  assert.equal(box.size, 1);
  assert.equal(box.leaksAny(JSON.stringify({ ok: true, sticky: "on" })), false, "a JSON boolean is no leak");
});

test("v1.2 bind: the probe listens on 0.0.0.0 where a plugin says bind_all_interfaces, and answers /_pill/healthz", { timeout: 60_000 }, async () => {
  const { HEALTH_PATH, bindsAll, listenHost } = await import("../lib/probe.mjs");
  const { PROBE_MJS } = await import("../lib/runenv.mjs");
  assert.equal(HEALTH_PATH, "/_pill/healthz");
  assert.equal(bindsAll({ capabilities: () => ({ endpoint: true, bind_all_interfaces: true }) }), true);
  assert.equal(bindsAll({ capabilities: () => ({ endpoint: true }) }), false);
  assert.equal(bindsAll({ capabilities: { bind_all_interfaces: true } }), true);
  assert.deepEqual([listenHost(true), listenHost(false)], ["0.0.0.0", "127.0.0.1"]);
  // The node probe itself, on every interface: /_pill/healthz and /healthz answer with its marker.
  const { createServer } = await import("node:net");
  const port = await new Promise((res) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => res(p));
    });
  });
  const child = spawn(process.execPath, [PROBE_MJS, String(port), "mk-bind", "0.0.0.0"], { stdio: ["ignore", "pipe", "pipe"] });
  try {
    const said = await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error("the probe did not listen")), 10_000);
      child.stdout.on("data", (d) => {
        clearTimeout(t);
        res(String(d));
      });
    });
    assert.match(said, new RegExp(`listening 0\\.0\\.0\\.0:${port}`));
    for (const path of [HEALTH_PATH, "/healthz"]) {
      const r = await fetch(`http://127.0.0.1:${port}${path}`);
      assert.equal(r.status, 200, path);
      assert.match(await r.text(), /ok mk-bind/);
    }
  } finally {
    child.kill("SIGKILL");
  }
});
