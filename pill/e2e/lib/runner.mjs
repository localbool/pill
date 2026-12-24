// The run: a sandbox, the real-home guard around everything, each lane in
// turn (a lane that throws is that lane's failure, not the run's end), then
// report.json and report.html, then the sandbox removed (unless --keep).

import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, platform, release, tmpdir } from "node:os";
import { join } from "node:path";
import { realHarnessDirs, createIsolationGuard, snapshot, diffSnapshots } from "./isolation.mjs";
import { locateBinaries } from "./hub.mjs";
import { LaneRecorder, FAIL, PASS, finalizeReport, newReport, writeReport } from "./report.mjs";
import { createSandbox } from "./sandbox.mjs";
import { makeStubBinDir, makeStubRunCloud } from "./stubs.mjs";
import { installShutdownHandlers, isAborted, liveProcesses, onAbort } from "./proc.mjs";
import * as lane1 from "../lanes/lane1-clean-room.mjs";
import * as lane2 from "../lanes/lane2-live-harnesses.mjs";
import * as lane3 from "../lanes/lane3-features.mjs";
import * as lane4 from "../lanes/lane4-scale.mjs";
import * as lane5 from "../lanes/lane5-visual.mjs";
import * as lane6 from "../lanes/lane6-mobile-rcsim.mjs";
import * as lane7 from "../lanes/lane7-upgrade.mjs";
import * as lane8 from "../lanes/lane8-install.mjs";

export const LANE_MODULES = { 1: lane1, 2: lane2, 3: lane3, 4: lane4, 5: lane5, 6: lane6, 7: lane7, 8: lane8 };

export function newRunId(now = new Date()) {
  return `e2e-${now.toISOString().replace(/[-:]/g, "").replace(/\..*/, "")}-${Math.random().toString(36).slice(2, 7)}`;
}

/** The real harness homes the guard watches: PILL_E2E_REAL_HOME points it at another home (the tests' fake one). */
function guardDirs(env) {
  return realHarnessDirs(env.PILL_E2E_REAL_HOME || homedir());
}

/**
 * @param {ReturnType<import('./args.mjs').parseArgs>} plan
 * @param {{ env?: Record<string,string|undefined>, log?: (s: string) => void, laneModules?: Record<number, any> }} opts
 */
export async function runE2E(plan, { env = process.env, log = (s) => process.stderr.write(`${s}\n`), laneModules = LANE_MODULES } = {}) {
  const runId = newRunId();
  const out = plan.out ? plan.out : realpathSync(mkdtempSync(join(tmpdir(), "pill-e2e-report-")));
  mkdirSync(out, { recursive: true });
  const sandbox = createSandbox({ out, keep: plan.keep });
  const report = newReport({
    runId,
    mode: plan.mode,
    plan: { lanes: plan.lanes, live: !!plan.live, harnesses: plan.harnesses, tiers: plan.tiers, uiTier: plan.uiTier ?? null, uiOnly: !!plan.uiOnly, upgradeFrom: plan.upgradeFrom, dryRun: plan.dryRun, isolation: plan.isolation, strict: plan.strict },
    environment: { node: process.version, platform: `${platform()} ${release()}`, offbox: !!(env.OFFBOX_RUN_ID || env.OFFBOX), ci: !!env.CI, sandbox: sandbox.root, artifacts: out },
  });
  const guard = createIsolationGuard({ dirs: guardDirs(env), mode: plan.isolation, markers: [sandbox.marker, sandbox.root] });
  guard.start();
  const ctx = { plan, sandbox, report, runId, env, log, bins: null, capabilities: null, isAborted };
  if (!plan.dryRun) ctx.bins = locateBinaries(plan.binDir ?? undefined);
  log(`pill-e2e ${plan.mode}: run ${runId}; sandbox ${sandbox.root}; artifacts ${out}`);

  // Ctrl-C / SIGTERM: children are stopped and Run Cloud sessions released
  // first (lib/proc.mjs, Lane 6), then the partial report, then the sandbox.
  let written = null;
  let current = null;
  const finish = (aborted) => {
    if (written) return written;
    if (aborted) {
      report.aborted = aborted;
      if (current) {
        current.fail("aborted", `the run was stopped by ${aborted} during this lane`);
        report.lanes.push(current.toJSON());
        current = null;
      }
    }
    try {
      report.isolationProof = guard.finish();
    } catch {}
    report.capabilities = ctx.capabilities ?? {};
    finalizeReport(report, { strict: plan.strict });
    if (report.selfTest?.some((c) => c.status === FAIL)) report.overallPass = false;
    const leftover = liveProcesses();
    if (leftover.length) report.environment.leftoverProcesses = leftover;
    written = writeReport(out, report);
    report.files = { json: written.json, html: written.html };
    return written;
  };
  installShutdownHandlers();
  const offReport = onAbort(
    (sig) => {
      finish(sig);
      process.stderr.write(`pill-e2e: partial report ${written?.json}\n`);
    },
    { order: 80, name: "partial report" },
  );
  const offSandbox = onAbort(() => sandbox.cleanup({ force: true }), { order: 90, name: "sandbox scrub" });

  try {
    if (plan.selfTest) await selfTest(ctx, laneModules);
    else {
      for (const n of plan.lanes) {
        if (isAborted()) break;
        const mod = laneModules[n];
        const lane = new LaneRecorder(n, mod.name);
        current = lane;
        log(`lane ${n}: ${mod.name}${plan.dryRun ? " (plan)" : ""}`);
        try {
          if (plan.dryRun) mod.plan(ctx, lane);
          else await mod.run(ctx, lane);
        } catch (e) {
          lane.fail("lane", `the lane stopped: ${e?.stack ?? e}`);
        }
        const j = lane.toJSON();
        current = null;
        report.lanes.push(j);
        log(`lane ${n}: ${j.status} (${j.checks.filter((c) => c.status === PASS).length} pass, ${j.checks.filter((c) => c.status === FAIL).length} fail, ${j.checks.length} checks)`);
      }
    }
  } finally {
    offReport();
    offSandbox();
    finish(null);
    sandbox.cleanup();
    log(`pill-e2e: ${report.overallPass ? "PASS" : "FAIL"} — ${written.json}`);
  }
  return report;
}

// ------------------------------------------------------------------ self-test
// The runner proving itself without a real build, account or simulator:
// Lanes 1, 6 and 7 run for real against stub binaries and a stub rcsim; the
// others are planned. Then the guard is shown to catch a write.

async function selfTest(ctx, laneModules) {
  const { sandbox, report } = ctx;
  const checks = (report.selfTest = []);
  const expect = (name, ok, detail) => checks.push({ name, status: ok ? PASS : FAIL, detail });
  const stubCur = makeStubBinDir(sandbox.dir("stub-bin", "cur"), { version: "1.1.0", schema: 2 });
  const stubPrev = makeStubBinDir(sandbox.dir("stub-bin", "prev"), { version: "1.0.0", schema: 1 });
  const rc = makeStubRunCloud(sandbox.dir("stub-runcloud"));
  const saved = { ...process.env };
  Object.assign(process.env, { PILL_E2E_RCSIM: rc.rcsim, PILL_E2E_RUNCLOUD: rc.runcloud, PILL_E2E_MOBILE_URL: "https://pill.invalid/e2e", PILL_E2E_RCSIM_HEARTBEAT_MS: "60000" });
  const plans = { ...ctx.plan };
  try {
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const mod = laneModules[n];
      const lane = new LaneRecorder(n, mod.name);
      const sub = { ...ctx, bins: locateBinaries(stubCur), plan: { ...plans, dryRun: false, mode: "lanes", live: false, upgradeFrom: n === 7 ? stubPrev : null } };
      try {
        if (n === 1 || n === 6 || n === 7) await mod.run(sub, lane);
        else mod.plan(sub, lane);
      } catch (e) {
        lane.fail("lane", `the lane stopped: ${e?.stack ?? e}`);
      }
      report.lanes.push(lane.toJSON());
    }
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
  const lanes = Object.fromEntries(report.lanes.map((l) => [l.id, l]));
  expect("lane1-against-stubs", lanes[1].status === PASS, lanes[1].checks.map((c) => `${c.name}:${c.status}`).join(", "));
  expect("lane1-mobility-gated", lanes[1].checks.some((c) => c.name === "hub-mobility" && c.status === "skipped_pending_slice_d"), "hub mobility waits for Slice D");
  expect("lane6-released", report.mobileChecks.released.length === 2 && report.mobileChecks.released.every((r) => r.released), JSON.stringify(report.mobileChecks.released));
  expect("lane7-active-with-upgrade-from", lanes[7].status === PASS, lanes[7].checks.map((c) => `${c.name}:${c.status}`).join(", "));
  const dormant = new LaneRecorder(7, lane7.name);
  await lane7.run({ ...ctx, plan: { ...ctx.plan, upgradeFrom: null } }, dormant);
  expect("lane7-dormant-without-upgrade-from", dormant.toJSON().status === "dormant_pre_v1", dormant.toJSON().status);

  // The guard: a fake home, untouched, then written.
  const fake = sandbox.dir("fake-home");
  mkdirSync(join(fake, ".claude"), { recursive: true });
  const g = createIsolationGuard({ dirs: realHarnessDirs(fake), mode: "strict" });
  g.start();
  const clean = g.finish();
  writeFileSync(join(fake, ".claude", "settings.json"), "{}");
  const dirty = g.finish();
  expect("isolation-guard-clean", clean.pass, `${clean.created + clean.modified + clean.removed} changes`);
  expect("isolation-guard-catches-write", !dirty.pass && dirty.violations.some((v) => v.path.endsWith("settings.json")), JSON.stringify(dirty.violations.slice(0, 2)));
  const before = snapshot([join(fake, ".claude")]);
  const after = snapshot([join(fake, ".claude")]);
  expect("isolation-snapshot-stable", diffSnapshots(before, after).modified.length === 0, "two snapshots of an idle folder agree");
}
