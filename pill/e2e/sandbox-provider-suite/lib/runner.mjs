// The suite's runner: guard → isolated run folder → plugin (the target, and
// the fault-injected failing provider #1 for failover) → optional isolated
// test hub → the chosen categories → ALWAYS, in `finally`: the test hub
// stopped, the orphan sweep of every provider used, the scorecard written
// (JSON + Markdown, redacted, then scanned for any secret), the run folder
// removed. SIGINT / SIGTERM abort the categories (nothing new is made from
// then on) and still reach the sweep; a second signal exits at once, after a
// partial scorecard.

import { randomBytes } from "node:crypto";
import { accessSync, constants, existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { installShutdownHandlers, sleep, stopAllSync } from "../../lib/proc.mjs";
import { USAGE, parseArgs } from "./args.mjs";
import { assertSafeOutDir, environmentNotes } from "./guard.mjs";
import { bootHub, hubBuild, sp0bGates } from "./hubenv.mjs";
import { createPlugin } from "./plugin.mjs";
import { createRunEnv } from "./runenv.mjs";
import { prepareCat3Harness } from "./cat3harness.mjs";
import { CATEGORIES, createScorecard } from "./scorecard.mjs";
import { createSecretBox, readCredential, redactProcessOutput } from "./secrets.mjs";
import { baselineOf, createLedger, sweep } from "./sweep.mjs";

import * as cat1 from "../categories/cat1-conformance.mjs";
import * as cat2 from "../categories/cat2-heavy-jobs.mjs";
import * as cat3 from "../categories/cat3-thread-lifecycle.mjs";
import { stopForge } from "../categories/cat3-hub-harness.mjs";
import * as cat4 from "../categories/cat4-idle-resume.mjs";
import * as cat5 from "../categories/cat5-warm-bases.mjs";
import * as cat6 from "../categories/cat6-security.mjs";
import * as cat7 from "../categories/cat7-chaos.mjs";
import * as cat8 from "../categories/cat8-ui-hook.mjs";

const RUNNERS = { 1: cat1, 2: cat2, 3: cat3, 4: cat4, 5: cat5, 6: cat6, 7: cat7, 8: cat8 };

const say = (s) => process.stderr.write(`${s}\n`);

function checkProgram(path) {
  const p = resolve(path);
  if (!existsSync(p) || !statSync(p).isFile()) throw new Error(`--plugin ${p}: no such program`);
  accessSync(p, constants.X_OK);
  if (!/^pill-sandbox-[A-Za-z0-9._-]+$/.test(p.split("/").pop())) say(`sandbox-suite: note: ${p.split("/").pop()} is not named pill-sandbox-<name>, as a provider's program must be`);
  return p;
}

/** Runs the suite; resolves to the exit code. */
export async function main(argv, { env = process.env } = {}) {
  let opts;
  try {
    opts = parseArgs(argv, env);
  } catch (e) {
    say(`sandbox-suite: ${e.message}`);
    return 2;
  }
  if (opts.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const runId = opts.runId ?? randomBytes(4).toString("hex");
  const prefix = `pill-e2e-${runId}`;
  const mode = opts.sweepOnly ? "sweep" : opts.live ? "live" : opts.staticOnly ? "static" : "mock";
  const secrets = createSecretBox();

  let credential = null;
  try {
    const cred = readCredential(opts.credentialEnv, env);
    if ((opts.live || opts.sweepOnly) && !cred.present) throw new Error(`--credential-env ${opts.credentialEnv}: that variable is not set (or empty)`);
    credential = cred.value();
  } catch (e) {
    say(`sandbox-suite: ${e.message}`);
    return 2;
  }
  if (mode === "mock") credential = `mock-cred-${randomBytes(16).toString("hex")}`;
  if (credential) secrets.add(credential);
  const restore = redactProcessOutput(secrets);

  let program = null;
  try {
    if (opts.plugin) program = checkProgram(opts.plugin);
  } catch (e) {
    say(`sandbox-suite: ${e.message}`);
    restore();
    return 2;
  }

  if (opts.dryRun) {
    say(`sandbox-suite (dry run): ${mode} run ${runId}, prefix ${prefix}`);
    say(`  plugin: ${program ?? "the bundled mock v1.2"}${opts.providerId ? ` (${opts.providerId})` : ""}`);
    say(`  credential: ${opts.credentialEnv ? `from $${opts.credentialEnv}` : mode === "mock" ? "a random mock key" : "none"}`);
    say(`  category 3 hub thread: ${opts.cat3Harness === "live" ? `live harness ${opts.cat3LiveHarness} (spends its model tokens)` : opts.cat3Harness === "scripted" ? "the scripted ACP agent (no model, $0)" : "off"}`);
    say(`  categories: ${opts.scenarios.map((i) => `${i} ${CATEGORIES.find((c) => c.id === i).key}`).join(", ")}`);
    const b = hubBuild(opts.binDir);
    say(`  test hub: ${opts.hub === "off" ? "off" : b.hub ? `${b.bins.hub}${b.node ? " + pill-node" : " (no pill-node: jobs/threads skipped)"}` : "not built (hub-level checks skipped)"}`);
    say("  then: the orphan sweep (list + warm list by prefix, destroy, verify 0), scorecard.json + scorecard.md");
    restore();
    return 0;
  }

  let run;
  try {
    run = createRunEnv({ dataDir: opts.dataDir, keep: opts.keep, runId, credentialEnv: opts.credentialEnv });
  } catch (e) {
    say(`sandbox-suite: ${e.message}`);
    restore();
    return 2;
  }
  let outDir;
  try {
    outDir = opts.out ? assertSafeOutDir(opts.out, { env }) : mkdtempSync(join(tmpdir(), `pill-spsuite-report-${runId}-`));
  } catch (e) {
    say(`sandbox-suite: ${e.message}`);
    run.cleanup({ force: true });
    restore();
    return 2;
  }

  const mock = program ? null : run.mockPlugin("mock", opts.faults ?? {});
  if (!program) program = mock.program;
  const ledger = createLedger();
  // A static run never makes, wakes, stops or removes anything: refused at the call itself.
  const plugin = createPlugin(program, { baseEnv: run.env(), credential, secrets, ledger, label: opts.providerId ?? (mock ? "mock" : program.split("/").pop()), staticRun: mode === "static" });
  // Provider #1 for failover: the bundled mock, failing every create with capacity_exhausted. Costs nothing.
  const failMock = run.mockPlugin("mock-failing", { create_fail: { code: "capacity_exhausted", message: "fault injected: no room" } });
  const failCredential = `mock-fail-cred-${randomBytes(12).toString("hex")}`;
  secrets.add(failCredential);
  const failLedger = createLedger();
  const failPlugin = createPlugin(failMock.program, { baseEnv: run.env(), credential: failCredential, secrets, ledger: failLedger, label: "failing provider #1 (mock)", staticRun: mode === "static" });

  const card = createScorecard({ runId, mode, plugin, providerId: opts.providerId, secrets, log: say });
  card.environment = { node: process.version, platform: `${process.platform}-${process.arch}`, runFolder: run.root, guard: environmentNotes(env) };
  for (const n of card.environment.guard) card.notes.push(n);

  if (opts.sweepOnly) {
    // A killed run's leftovers, by its prefix alone: list + warm list, destroy, verify 0.
    say(`sandbox-suite: sweep only, run ${runId} (prefix ${prefix}) at ${program}`);
    let s;
    try {
      await plugin.describe();
      s = await sweep({ plugin, prefix, ledger, baseline: null, byPrefixOnly: true, log: say });
    } catch (e) {
      s = { plugin: plugin.label, prefix, ok: false, sandboxes: { found: [], destroyed: [], alreadyGone: [], failed: [], remaining: ["(sweep crashed)"] }, warm: { found: [], deleted: [], failed: [], remaining: [] }, unverified: ["the sweep crashed"], errors: [String(e?.message ?? e)] };
    }
    card.sweep.push(s);
    card.notes.push("--sweep-only: no category ran");
    for (const n of s.notes ?? []) card.notes.push(n);
    const written = card.write(outDir, { strict: opts.strict });
    say(`  ${s.ok ? "ok" : "FAIL"}: sandboxes found ${s.sandboxes.found.length}, destroyed ${s.sandboxes.destroyed.length}, already gone ${s.sandboxes.alreadyGone?.length ?? 0}, remaining ${s.sandboxes.remaining.length}; warm bases found ${s.warm.found.length}, deleted ${s.warm.deleted.length}, remaining ${s.warm.remaining.length}`);
    for (const u of s.unverified ?? []) say(`  UNVERIFIED: ${u}`);
    say(`sandbox-suite: scorecard ${written.json}`);
    if (opts.json) process.stdout.write(`${JSON.stringify(written.result, null, 2)}\n`);
    run.cleanup();
    restore();
    return s.ok ? 0 : 1;
  }

  const ctx = {
    opts,
    env,
    runId,
    prefix,
    mode,
    run,
    outDir,
    secrets,
    credential,
    plugin,
    ledger,
    mock,
    card,
    ttlS: 3600,
    aborted: false,
    reaped: new Set(),
    hub: null,
    hubBuild: null,
    hubWhy: null,
    hubProvider: null,
    // Where job and probe files go in a sandbox: the mock's "sandboxes" share this machine, so its own temp folder, never /tmp.
    stateDir: mock ? run.dir("tmp", "sandbox-state") : "/tmp",
    // Long calls an abort waits for before the sweep (`pill-hub plugin test --live`).
    inflight: new Set(),
    // What `pill-hub plugin test --live` made, if it ran: the sweep's to check, and nothing else named pill-conformance.
    conformance: { ran: false, ids: [] },
    failover: { plugin: failPlugin, mock: failMock, ledger: failLedger, credential: failCredential, hubProvider: null },
    tag: (name) => `${prefix}-${name}`,
  };
  let machine = null;
  ctx.hubMachineThread = () => {
    machine ??= (async () => {
      const t = await ctx.hub.threadWithMachine("jobs", { prefix });
      await ctx.hub.turn(t.thread, "Say hi.", 180_000);
      return t;
    })();
    return machine;
  };

  // Signals. pill/e2e/lib/proc.mjs's own handler (runAbort) ends the process synchronously, before any sweep
  // could run, so the run takes the first SIGINT/SIGTERM itself: proc.mjs's tracking and exit kill are kept,
  // its two signal listeners (and only those) are taken off. The first signal aborts the categories (nothing
  // new is made or woken, in-flight execs end, a create in flight is let settle) and goes on to the sweep;
  // the second exits at once.
  const before = { SIGINT: process.listeners("SIGINT"), SIGTERM: process.listeners("SIGTERM") };
  installShutdownHandlers();
  for (const sig of ["SIGINT", "SIGTERM"]) for (const l of process.listeners(sig)) if (!before[sig].includes(l)) process.off(sig, l);
  let abortedBy = null;
  let wake = null;
  const abortP = new Promise((r) => (wake = r));
  const onSignal = (sig) => {
    if (abortedBy && sig === "deadline") return;
    if (abortedBy) {
      say(`sandbox-suite: ${sig} again: exiting now; the sweep did not finish — check the provider for sandboxes named ${prefix}-*`);
      try {
        card.aborted = `${abortedBy}+${sig}`;
        card.write(outDir, { strict: opts.strict });
      } catch {}
      stopAllSync(200);
      process.exit(sig === "SIGTERM" ? 143 : 130);
    }
    abortedBy = sig;
    ctx.aborted = true;
    plugin.abort();
    failPlugin.abort();
    card.aborted = sig;
    say(`\nsandbox-suite: ${sig}: stopping the categories; in-flight creates settle, then the orphan sweep runs (${sig} again to exit at once)`);
    wake(sig);
  };
  const onInt = () => onSignal("SIGINT");
  const onTerm = () => onSignal("SIGTERM");
  process.on("SIGINT", onInt);
  process.on("SIGTERM", onTerm);
  // The run's own deadline: under a boat.dev job_start, a stop or a timeout gives the job 1 s (TERM, then KILL),
  // far too little for any sweep. The suite stops itself first, with room to settle and sweep.
  const deadlineS = opts.deadlineS ?? (mode === "live" ? DEFAULT_LIVE_DEADLINE_S : null);
  const deadline = deadlineS
    ? setTimeout(() => {
        if (abortedBy) return;
        say(`\nsandbox-suite: the run's deadline (--deadline-s ${deadlineS}) is reached: stopping the categories; the sweep runs next`);
        onSignal("deadline");
      }, deadlineS * 1000)
    : null;
  deadline?.unref?.();

  let runnerError = null;
  say(`sandbox-suite: ${mode} run ${runId} (prefix ${prefix}) on ${mock ? "the bundled mock v1.2" : program}; folder ${run.root}`);
  const categories = (async () => {
    if (!plugin.described) await plugin.describe();
    await failPlugin.describe();
    // A baseline only where the run may make something; null when it cannot be read.
    ctx.baseline = mode === "static" ? null : await baselineOf(plugin);
    await bootTestHub(ctx);
    for (const id of opts.scenarios) {
      if (ctx.aborted) break;
      const meta = CATEGORIES.find((c) => c.id === id);
      say(`\n[${id}] ${meta.title}`);
      const cat = card.category(id);
      await RUNNERS[id].run(ctx, cat);
      if (!ctx.aborted) cat.completed = true;
    }
  })();
  try {
    await Promise.race([categories, abortP]);
  } catch (e) {
    runnerError = e;
    card.notes.push(`runner: ${e?.message ?? e}`);
    say(`sandbox-suite: ${secrets.redact(e?.stack ?? e)}`);
  } finally {
    ctx.aborted = true;
    plugin.abort();
    failPlugin.abort();
    // 1. What is in flight settles first: a create's id must reach the ledger; plugin test --live destroys its own.
    clearTimeout(deadline);
    const createsLeft = [...(await plugin.settle(CREATE_SETTLE_MS)), ...(await failPlugin.settle(30_000))];
    if (ctx.inflight.size) {
      say(`sandbox-suite: waiting for ${ctx.inflight.size} pill-hub plugin test run(s) to end`);
      await Promise.race([Promise.allSettled([...ctx.inflight]), sleep(PLUGIN_TEST_SETTLE_MS)]);
    }
    const pluginTestLeft = ctx.inflight.size;
    // The categories themselves, briefly (they make nothing more now).
    await Promise.race([categories.catch(() => {}), sleep(30_000)]);
    // 2. The hub: its jobs stopped (it destroys their sandboxes), the ids it made read, then it stops.
    let hubSandboxes = [];
    let undrained = [];
    const threads = ctx.hub ? [...ctx.hub.threads] : [];
    if (ctx.hub) {
      try {
        const d = await ctx.hub.drainJobs(120_000);
        undrained = d.left;
        if (d.left.length) card.notes.push(`${d.left.length} hub job(s) did not end when stopped: ${d.left.join(", ")}`);
      } catch (e) {
        card.notes.push(`draining the hub's jobs: ${e?.message ?? e}`);
      }
      try {
        const made = await ctx.hub.madeSandboxes({ provider: ctx.hubProvider?.id });
        hubSandboxes = made.ids;
        for (const e of made.errors) card.notes.push(e);
        // A run thread's sandbox the hub's list does not show, at a provider whose own list cannot tell threads apart: not ruled out.
        const byThread = plugin.fields().live_sandboxes && plugin.fields().owning_thread;
        if (!byThread) for (const t of made.unaccounted) ledger.onUnaccounted(["--thread", t], "is a test-hub thread's, and its sandbox showed in neither list");
      } catch {}
      try {
        await ctx.hub.stop();
      } catch {}
    }
    // Category 3's forge (a server in this process) and anything else this run started (a plugin test past
    // its wait, an --ui-smoke) go now, before the sweep.
    await stopForge(ctx);
    stopAllSync(300);
    say("\n[sweep] orphan sweep");
    for (const [p, l, base, extra] of [
      [plugin, ledger, ctx.baseline ?? null, { hubSandboxes, conformance: ctx.conformance }],
      [failPlugin, failLedger, null, {}],
    ]) {
      try {
        const s = await sweep({ plugin: p, prefix, ledger: l, baseline: base, threads, verifyOnly: mode === "static", log: say, ...extra });
        if (p === plugin && createsLeft.length) s.unverified.push(`still in flight at the sweep: ${createsLeft.join(", ")}; what they make is not seen`);
        if (p === plugin && undrained.length && !(p.fields().live_sandboxes && p.fields().owning_thread)) s.unverified.push(`${undrained.length} hub job(s) did not end when stopped, and the provider cannot list sandboxes by thread`);
        if (p === plugin && pluginTestLeft) s.unverified.push("pill-hub plugin test --live had not ended when the sweep ran");
        s.ok = s.ok && s.unverified.length === 0;
        card.sweep.push(s);
        say(`  ${s.ok ? "ok" : "FAIL"} ${p.label}${s.verifyOnly ? " (verify only)" : ""}: sandboxes found ${s.sandboxes.found.length}, destroyed ${s.sandboxes.destroyed.length}, already gone ${s.sandboxes.alreadyGone?.length ?? 0}, remaining ${s.sandboxes.remaining.length}; warm bases found ${s.warm.found.length}, deleted ${s.warm.deleted.length}, remaining ${s.warm.remaining.length}`);
        if (s.sandboxes.remaining.length || s.warm.remaining.length) say(`  ORPHANS at ${p.label} (billable, clean up by hand): ${[...s.sandboxes.remaining, ...s.warm.remaining].join(", ")}`);
        for (const u of s.unverified) say(`  UNVERIFIED at ${p.label}: ${u}`);
      } catch (e) {
        card.sweep.push({ plugin: p.label, prefix, ok: false, sandboxes: { found: [], destroyed: [], alreadyGone: [], failed: [], remaining: ["(sweep crashed)"] }, warm: { found: [], deleted: [], failed: [], remaining: [] }, unverified: ["the sweep crashed"], errors: [String(e?.message ?? e)] });
        say(`  FAIL ${p.label}: the sweep crashed: ${e?.message ?? e}`);
      }
    }
  }

  let written = card.write(outDir, { strict: opts.strict });
  // Nothing the suite wrote may hold a secret: scanned, after redaction.
  const leakedFiles = [written.json, written.md, join(outDir, "ui-hook.json")].filter((f) => existsSync(f) && secrets.leaksAny(readFileSync(f, "utf8")));
  if (leakedFiles.length) {
    card.notes.push(`a written report held a secret (${leakedFiles.join(", ")}): the run fails`);
    card.aborted = card.aborted ?? "secret-in-report";
    written = card.write(outDir, { strict: opts.strict });
  }
  const r = written.result;
  const pass = r.overallPass && !runnerError && !leakedFiles.length;
  say(`\nsandbox-suite: ${pass ? "PASS" : "FAIL"} — ${r.categories.map((c) => `${c.id}:${c.status}`).join(" ")} · sweep ${r.sweep.every((s) => s.ok) ? "clean" : "NOT CLEAN (orphans or unverified)"}`);
  say(`sandbox-suite: scorecard ${written.json} and ${written.md}`);
  if (opts.json) process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
  run.cleanup();
  process.off("SIGINT", onInt);
  process.off("SIGTERM", onTerm);
  restore();
  if (abortedBy === "deadline") return 1;
  if (abortedBy) return abortedBy === "SIGTERM" ? 143 : 130;
  return pass ? 0 : 1;
}

/** A live run's own deadline when --deadline-s is not given: under the boat.dev job's default hour, with the abort path's waits and the sweep after it. */
export const DEFAULT_LIVE_DEADLINE_S = 3000;

/** How long an abort lets an in-flight create settle (the hub's create limit and a margin). */
const CREATE_SETTLE_MS = 200_000;
/** How long an abort waits for `pill-hub plugin test --live` to end on its own. */
const PLUGIN_TEST_SETTLE_MS = 300_000;

/** Boots the isolated test hub when asked and built; says why not otherwise. */
async function bootTestHub(ctx) {
  const { opts } = ctx;
  if (opts.hub === "off") {
    ctx.hubWhy = { reason: "hub_off", detail: "--hub off" };
    return;
  }
  const build = hubBuild(opts.binDir);
  ctx.hubBuild = build;
  if (!build.hub) {
    ctx.hubWhy = { reason: "needs_hub_build", detail: `pill-hub is not in ${build.bins.dir} (build it, or pass --bin-dir)` };
    if (opts.hub === "required") throw new Error(`--hub required: ${ctx.hubWhy.detail}`);
    return;
  }
  say(`\n[hub] isolated test hub from ${build.bins.dir}${build.node ? " (with its local pill-node)" : ""}`);
  // A built hub that will not come up is a failure of the run, not a skip.
  const row = await ctx.card.category(8).check("isolated-test-hub-boot", async () => {
    try {
      // Category 3's hub thread on the bundled mock: the run's test CA (the hub dials a thread's sandbox at
      // https:// alone) and the scripted ACP agent in the mock's base. Made before the hub starts: it reads
      // SSL_CERT_FILE once.
      ctx.cat3 = prepareCat3Harness(ctx);
      ctx.hub = await bootHub(ctx.run, build.bins, { secrets: ctx.secrets, env: ctx.cat3.hubEnv });
      if (build.node) await ctx.hub.nodeOnline(120_000);
      ctx.hub.sp0b = sp0bGates(await ctx.hub.registry());
        // A static run's hub holds no key: nothing it does can reach the account.
      ctx.hubProvider = await ctx.hub.addProvider({ program: ctx.plugin.program, name: `${ctx.prefix} target`, credential: ctx.mode === "static" ? null : ctx.credential, heavy: false });
    } catch (e) {
      if (ctx.hub) {
        try {
          await ctx.hub.stop();
        } catch {}
      }
      ctx.hub = null;
      throw e;
    }
    return `fresh hub-data (new SQLite record + keys.db) in the run folder; hub on ${ctx.hub.clientsAddr} (loopback only)${build.node ? ", its local pill-node connected" : ""}; provider ${ctx.hubProvider.id} added with its key on stdin; SP-0b gates ${JSON.stringify(ctx.hub.sp0b)}`;
  });
  if (row.status !== "pass") {
    ctx.hubWhy = { reason: "hub_boot_failed", detail: row.detail };
    if (opts.hub === "required") throw new Error(`--hub required: ${ctx.hubWhy.detail}`);
  }
}
