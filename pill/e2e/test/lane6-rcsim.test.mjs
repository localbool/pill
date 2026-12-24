import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_JOURNEY, createArgs, runPlatform, sessionIdOf } from "../lanes/lane6-mobile-rcsim.mjs";
import { makeStubRunCloud } from "../lib/stubs.mjs";

const quick = DEFAULT_JOURNEY.filter((s) => s.do !== "wait");
const calls = (log) => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);

function setup(opts) {
  const dir = mkdtempSync(join(tmpdir(), "pill-e2e-rc-"));
  return { dir, ...makeStubRunCloud(join(dir, "bin"), opts) };
}

test("a session is created, driven and released", async () => {
  const s = setup();
  const r = await runPlatform("ios", { url: "https://pill.invalid/" }, { rcsim: s.rcsim, runcloud: s.runcloud, journey: quick, heartbeatMs: 60_000, artifacts: s.dir, label: "t1" });
  assert.equal(r.error, null);
  assert.equal(r.id, "sim_stub_ios");
  assert.equal(r.released, true);
  assert.equal(r.shots.length, 3);
  const log = calls(s.log);
  assert.match(log[0], /^rcsim create ios /);
  assert.ok(log.some((l) => /runcloud ios open-url https:\/\/pill.invalid\/ --id sim_stub_ios/.test(l)));
  assert.equal(log.at(-1), "rcsim release sim_stub_ios");
  rmSync(s.dir, { recursive: true, force: true });
});

test("a failing step still releases the session (finally)", async () => {
  const s = setup({ fail: ["screenshot"] });
  const r = await runPlatform("android", { install: "/tmp/app.apk" }, { rcsim: s.rcsim, runcloud: s.runcloud, journey: quick, heartbeatMs: 60_000, artifacts: s.dir, label: "t2" });
  assert.match(r.error, /step \d+ shot/);
  assert.equal(r.released, true);
  const log = calls(s.log);
  assert.match(log[0], /--install \/tmp\/app\.apk/);
  assert.equal(log.at(-1), "rcsim release sim_stub_android");
  // Nothing after the failed step but the release.
  const failedAt = log.findIndex((l) => /screenshot/.test(l));
  assert.deepEqual(log.slice(failedAt + 1), ["rcsim release sim_stub_android"]);
  rmSync(s.dir, { recursive: true, force: true });
});

test("a journey that throws mid-way still releases", async () => {
  const s = setup();
  const r = await runPlatform("ios", { url: "https://pill.invalid/" }, { rcsim: s.rcsim, runcloud: s.runcloud, journey: [{ do: "nonsense" }], heartbeatMs: 60_000, artifacts: s.dir, label: "t3" });
  assert.match(r.error, /unknown step/);
  assert.equal(r.released, true);
  rmSync(s.dir, { recursive: true, force: true });
});

test("no session made: nothing to release, and the failure is reported", async () => {
  const s = setup({ createFails: true });
  const r = await runPlatform("ios", { url: "https://pill.invalid/" }, { rcsim: s.rcsim, runcloud: s.runcloud, journey: quick, heartbeatMs: 60_000, artifacts: s.dir, label: "t4" });
  assert.equal(r.id, null);
  assert.match(r.error, /rcsim create ios/);
  assert.ok(!calls(s.log).some((l) => l.startsWith("rcsim release")));
  rmSync(s.dir, { recursive: true, force: true });
});

test("the heartbeat fires while a session is held, and stops after release", async () => {
  const s = setup();
  const r = await runPlatform("ios", { url: "https://pill.invalid/" }, { rcsim: s.rcsim, runcloud: s.runcloud, journey: [{ do: "wait", ms: 700 }], heartbeatMs: 150, artifacts: s.dir, label: "t5" });
  assert.ok(r.heartbeats >= 2, `heartbeats ${r.heartbeats}`);
  const n = r.heartbeats;
  await new Promise((res) => setTimeout(res, 400));
  assert.equal(r.heartbeats, n);
  rmSync(s.dir, { recursive: true, force: true });
});

test("session ids are read from rcsim's JSON", () => {
  assert.equal(sessionIdOf('{"id":"abc123"}'), "abc123");
  assert.equal(sessionIdOf('noise\n{"sessionId":"xyz789"}'), "xyz789");
  assert.equal(sessionIdOf("session: sim_9988776"), "sim_9988776");
  assert.equal(sessionIdOf(""), null);
});

test("an uploaded iOS asset is launched with an idempotency key; an Android asset is installed on create", () => {
  const ios = createArgs("ios", { asset: "ast_1" }, { label: "e2e-run1", runId: "e2e-run1" });
  assert.deepEqual(ios.slice(0, 6), ["launch", "ios", "--asset", "ast_1", "--idempotency-key", "pill-e2e-e2e-run1-ios"]);
  assert.ok(ios.includes("--name") && ios.includes("pill-e2e e2e-run1") && ios.includes("--json"));
  assert.ok(!ios.includes("--install-asset"));
  const and = createArgs("android", { asset: "ast_2" }, { label: "r" });
  assert.equal(and[0], "create");
  assert.deepEqual(and.slice(-2), ["--install-asset", "ast_2"]);
  assert.deepEqual(createArgs("android", { install: "/a.apk" }, { label: "r" }).slice(-2), ["--install", "/a.apk"]);
});

test("a release refused with exit 3 (control API down) is retried with backoff until it goes", async () => {
  const s = setup({ releaseFails: 3 });
  const r = await runPlatform("ios", { url: "https://pill.invalid/" }, { rcsim: s.rcsim, runcloud: s.runcloud, journey: quick, heartbeatMs: 60_000, artifacts: s.dir, label: "t6", releaseBackoffMs: [10, 20, 30, 40] });
  assert.equal(r.released, true);
  assert.equal(r.releaseAttempts, 4);
  assert.equal(calls(s.log).filter((l) => l.startsWith("rcsim release")).length, 4);
  rmSync(s.dir, { recursive: true, force: true });
});

test("five refusals: the session is reported unreleased (never silently dropped)", async () => {
  const s = setup({ releaseFails: 10 });
  const r = await runPlatform("ios", { url: "https://pill.invalid/" }, { rcsim: s.rcsim, runcloud: s.runcloud, journey: quick, heartbeatMs: 60_000, artifacts: s.dir, label: "t7", releaseBackoffMs: [5, 5, 5, 5] });
  assert.equal(r.released, false);
  assert.equal(r.releaseAttempts, 5);
  rmSync(s.dir, { recursive: true, force: true });
});
