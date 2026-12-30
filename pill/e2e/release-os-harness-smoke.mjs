#!/usr/bin/env node
// The pre-publish gate of a release, one operating system at a time: the
// packaged pill-hub, with the pill-node and pill-gateway beside it, says a
// live "Hi" on every harness pill-router serves.
//
//   1. each program given says its version (one that crashes is named with
//      its signal);
//   2. a fresh hub starts in a short temp folder with its bundled node, and
//      `pill-node install-harness` installs each harness at its pinned build
//      in that folder;
//   3. the hub is connected to pill-router (`pill_router.connect`), and each
//      harness is put on it (`harness.set_auth`, mode `pill_router`);
//   4. each harness runs one real turn, in a thread of its own, on a small
//      model pill-router serves it now.
//
// A person's own harness homes and Pill data are never written: an isolation
// guard lists them before and after. On Linux the run has a home of its own.
// On macOS HOME is left as it is (the rule for harnesses there); the node
// gives each harness its own home under the run's folder.
//
//   node e2e/release-os-harness-smoke.mjs --hub <pill-hub> --node <pill-node> --router http://127.0.0.1:8317

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { availableParallelism, release, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { eventsSince, madeId, readTranscript, startHub, textOfKind, kindOf, waitNodeOnline } from "./lib/hub.mjs";
import { createIsolationGuard } from "./lib/isolation.mjs";
import { onAbort, runCommand, sleep } from "./lib/proc.mjs";
import { PROMPT, USAGE, candidateModels, judgeTurn, lastFailure, modelsRun, parseArgs, pooled, wrongModel } from "./lib/release-smoke.mjs";
import { assertNotProtected, scrubEnv } from "./lib/sandbox.mjs";

let opts;
try {
  opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(USAGE);
    process.exit(0);
  }
  for (const name of ["hub", "node", "pill"]) {
    if (!opts[name]) continue;
    if (!existsSync(opts[name])) throw new Error(`--${name}: no file at ${opts[name]}`);
    opts[name] = realpathSync(opts[name]);
  }
  if (process.getuid?.() === 0 && opts.harnesses.includes("claude-code")) throw new Error("run it as an ordinary user: Claude Code takes no full access as root, so its turn would fail for that alone");
} catch (err) {
  console.error(`${err.message}\n${USAGE}`);
  process.exit(2);
}

const log = (line) => console.error(line);
const mac = process.platform === "darwin";
/** Harnesses installed, then turned, at once: a machine's cores, kept from being swamped. */
const WIDTH = Math.max(2, Math.min(4, Math.floor(availableParallelism() / 2)));

// ------------------------------------------------------------ the run's world

// Short: the node's sockets live under it, and macOS's own temp folder is too deep for a socket's path.
const root = realpathSync(mkdtempSync(join(mac ? "/tmp" : tmpdir(), "pill-rel-")));
assertNotProtected(root);
const marker = root.split("/").pop();
const home = join(root, "home");
const harnessesDir = join(root, "harnesses");
const adaptersDir = join(root, "adapters");
const ownHome = mac ? {} : { HOME: home, PILL_NODE_REAL_HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_CACHE_HOME: join(home, ".cache"), XDG_DATA_HOME: join(home, ".local/share"), XDG_STATE_HOME: join(home, ".local/state") };
const sandbox = {
  root,
  hubData: join(root, "hub"),
  env(extra = {}) {
    return {
      ...scrubEnv(process.env),
      ...ownHome,
      TMPDIR: join(root, "tmp"),
      // The person's npm settings are not the release's: one holding back new packages (`min-release-age`) refuses a fresh pin.
      npm_config_cache: join(root, "npm-cache"),
      npm_config_userconfig: join(root, "npmrc"),
      // Harnesses are installed and looked for in the run's folder alone: none from the person's login shell, or an image's.
      PATH: [join(harnessesDir, "bin"), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
      ZERON_NO_LOGIN_SHELL: "1",
      PILL_HARNESSES_DIR: harnessesDir,
      ZERON_ADAPTERS_DIR: adaptersDir,
      PILL_SYSTEM_HARNESSES_DIR: join(root, "none"),
      // The hub's master key in its own folder: never the person's keychain (which the hub would ask, this TMPDIR not holding its data).
      PILL_KEYCHAIN: "0",
      PILL_E2E_RUN: marker,
      ...extra,
    };
  },
};
for (const d of [sandbox.hubData, join(root, "tmp"), home, harnessesDir, adaptersDir]) mkdirSync(d, { recursive: true });

const report = {
  schema: 1,
  label: opts.label,
  platform: `${process.platform}-${process.arch}`,
  os_release: release(),
  router: opts.router,
  started: new Date().toISOString(),
  programs: {},
  pill_router: null,
  harnesses: [],
  hub_exit: null,
  leftovers: [],
  isolation: null,
  error: null,
  pass: false,
};
const guard = createIsolationGuard({ mode: opts.guard, markers: [marker, root] });

const must = (out, what) => {
  if (!out?.ok) throw new Error(`${what}: ${JSON.stringify(out).slice(0, 600)}`);
  return out.result;
};

/** Waits until `check()` answers something, or null once `ms` passed. */
async function until(ms, check, every = 1000) {
  for (const end = Date.now() + ms; ; ) {
    const got = await check();
    if (got) return got;
    if (Date.now() >= end) return null;
    await sleep(every);
  }
}

/** The run's processes still there, by the folder in their command line. */
function running() {
  const out = spawnSync("ps", ["-axo", "pid=,command="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).stdout ?? "";
  return out
    .split("\n")
    .map((line) => line.trim().match(/^(\d+)\s+(.*)$/))
    .filter((m) => m && Number(m[1]) !== process.pid && m[2].includes(root))
    .map((m) => ({ pid: Number(m[1]), command: m[2].slice(0, 300) }));
}
function killLeft() {
  for (const { pid } of running()) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
}
const removeRoot = () => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
onAbort(
  () => {
    killLeft();
    if (!opts.keep) removeRoot();
  },
  { order: 90, name: "release smoke" },
);

/** `<program> --version`: what it said, or how it died. */
function versionOf(program) {
  const r = spawnSync(program, ["--version"], { env: sandbox.env(), encoding: "utf8", timeout: 60_000 });
  return { path: program, version: (r.stdout ?? "").trim() || null, exit: r.status, signal: r.signal, stderr: (r.stderr ?? "").trim().slice(-800) || null, error: r.error?.message ?? null, pass: r.status === 0 && !!r.stdout?.trim() };
}

/** The last of the log files the hub and its node keep under the run's folder. */
function logTails(most = 4000) {
  const tails = {};
  const walk = (dir, depth) => {
    if (depth > 5) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (!["homes", "threads", "node_modules"].includes(e.name)) walk(p, depth + 1);
      } else if (e.name.endsWith(".log")) tails[p.slice(root.length + 1)] = readFileSync(p, "utf8").slice(-most);
    }
  };
  walk(sandbox.hubData, 0);
  return tails;
}

let hub = null;

/** One live turn of `harness` on `model`, in a thread of its own. */
async function turn(harness, model) {
  const row = { model, ran: [], thread: null, elapsed_ms: null, ended: null, reply: null, pass: false, why: null };
  const started = Date.now();
  try {
    const made = await hub.cmd("thread.create", { title: `Hi ${harness}`, harness, model });
    row.thread = madeId(made);
    if (!row.thread) throw new Error(`thread.create: ${JSON.stringify(made).slice(0, 600)}`);
    must(await hub.cmd("thread.send", { thread: row.thread, text: PROMPT }), "thread.send");
    row.ended = await until(opts.turnMs, async () => {
      if (hub.proc.exited) throw new Error(`pill-hub stopped mid-turn: ${JSON.stringify(hub.proc.exited)}`);
      const ends = (await eventsSince(hub)).filter((e) => e.kind === "thread.turn_ended" && e.row?.id === row.thread);
      return ends.at(-1)?.detail ?? null;
    });
    const { entries } = await readTranscript(hub, row.thread);
    row.reply = textOfKind(entries).trim().slice(0, 400);
    const actions = [...new Set(entries.filter((e) => kindOf(e) === "action").map((e) => e.block))];
    row.ran = modelsRun(entries);
    Object.assign(row, judgeTurn({ ended: row.ended, reply: row.reply, actions }));
    const wrong = row.ran.length || row.pass ? wrongModel(harness, model, row.ran) : null;
    if (wrong) Object.assign(row, { pass: false, why: [wrong, row.why].filter(Boolean).join("; ") });
    const failure = row.ended ? null : lastFailure(entries);
    if (failure) row.why += `; its last try failed: ${failure.slice(0, 400)}`;
    if (!row.pass) row.last_entries = entries.slice(-8);
  } catch (err) {
    row.why = String(err.message || err).slice(0, 1000);
  }
  row.elapsed_ms = Date.now() - started;
  if (!row.pass && row.thread) row.thread_row = (await hub.get("thread", { thread: row.thread }))?.result ?? null;
  return row;
}

try {
  guard.start();
  for (const name of ["hub", "node", "pill"]) {
    if (!opts[name]) continue;
    const said = versionOf(opts[name]);
    report.programs[name] = said;
    log(`${name}: ${said.pass ? said.version : `FAIL exit=${said.exit} signal=${said.signal} ${said.stderr ?? said.error ?? ""}`}`);
  }
  if (Object.values(report.programs).some((p) => !p.pass)) throw new Error("a packaged program does not run");

  // Installed before the hub starts, so its node carries them from its first hello.
  report.harnesses = await pooled(opts.harnesses, WIDTH, async (harness) => {
    const started = Date.now();
    const r = await runCommand(opts.node, ["install-harness", harness], { env: sandbox.env(), timeoutMs: 900_000 });
    const row = { harness, install: { ok: r.code === 0, exit: r.code, elapsed_ms: Date.now() - started, said: `${r.stdout}\n${r.stderr}`.trim().slice(-800) }, carried: null, turn: null, second_try: null, pass: false, why: null };
    if (r.code !== 0) row.why = "pill-node install-harness failed";
    log(`${harness}: ${row.install.ok ? "installed" : `NOT INSTALLED exit=${r.code} ${row.install.said}`} (${row.install.elapsed_ms} ms)`);
    return row;
  });

  hub = await startHub(sandbox, { bins: { dir: dirname(opts.hub), hub: opts.hub, node: opts.node }, bundledNode: true, gateway: true, workspace: "release-smoke", owner: "Release smoke" });
  await waitNodeOnline(hub, null, 120_000);

  must(await hub.cmd("pill_router.connect", { url: opts.router }), "pill_router.connect");
  const synced = await until(60_000, async () => {
    const pr = (await hub.rows("workspace"))[0]?.pill_router;
    return pr?.status?.ok && Object.keys(pr.models ?? {}).length ? pr : null;
  });
  if (!synced) throw new Error(`pill-router did not sync: ${JSON.stringify((await hub.rows("workspace"))[0]?.pill_router ?? null).slice(0, 600)}`);
  report.pill_router = { version: synced.status.version ?? null, antigravity_broker: !!synced.status.antigravity_broker, models: Object.keys(synced.models).length };
  log(`pill-router ${report.pill_router.version}: ${report.pill_router.models} models`);
  // The hub keeps neither which harness a model is for nor whether it is dry now.
  const capabilities = await (await fetch(`${opts.router}/v1/capabilities`, { signal: AbortSignal.timeout(20_000) })).json();

  const ready = report.harnesses.filter((r) => r.install.ok);
  for (const { harness } of ready) {
    const added = await hub.cmd("harness.add", { name: harness, version: "1" });
    if (!added?.ok) log(`${harness}: harness.add: ${JSON.stringify(added).slice(0, 300)}`);
    must(await hub.cmd("harness.set_auth", { harness, mode: "pill_router" }), `harness.set_auth ${harness}`);
  }
  await pooled(ready, WIDTH, async (row) => {
    const { models, why } = candidateModels(row.harness, capabilities, Object.keys(synced.models));
    if (!models.length) {
      row.why = why;
      log(`${row.harness}: FAIL ${why}`);
      return;
    }
    const say = (t, what) => log(`${row.harness}: ${what}${t.pass ? "PASS" : "FAIL"} ${t.model} ${t.elapsed_ms} ms ${JSON.stringify(t.reply)}${t.why ? ` (${t.why})` : ""}`);
    row.turn = await turn(row.harness, models[0]);
    say(row.turn, "");
    Object.assign(row, { pass: row.turn.pass, why: row.turn.why });
    // A second model tells a provider that is down from a harness that is broken. The harness has failed all the same.
    if (!row.pass && models[1] && !hub.proc.exited) {
      row.second_try = await turn(row.harness, models[1]);
      say(row.second_try, "second try, for the report alone: ");
    }
  });
  if (hub.proc.exited) throw new Error(`pill-hub stopped by itself: ${JSON.stringify(hub.proc.exited)}`);
  // What the node says it has: the version each harness reports of itself.
  const nodes = (await hub.get("nodes"))?.result?.nodes ?? [];
  const carried = nodes.flatMap((n) => n.carries?.harnesses ?? []);
  for (const row of report.harnesses) row.carried = carried.find((h) => h.name === row.harness || h.name.toLowerCase().replaceAll(" ", "-") === row.harness) ?? null;
} catch (err) {
  report.error = String(err.message || err).slice(0, 2000);
  log(`the run: ${report.error}`);
} finally {
  if (hub) {
    if (report.error || report.harnesses.some((h) => !h.pass)) {
      report.logs = logTails();
      report.hub_output = `${hub.proc.stdout.slice(-4000)}\n${hub.proc.stderr.slice(-4000)}`;
    }
    const before = hub.proc.exited;
    report.hub_exit = { by_itself: !!before, ...(await hub.stop()) };
    // The gateway outlives its hub on purpose, and a running hub starts it again: ended last, as a person ends it.
    report.gateway_stop = await hub.cli(["gateway", "stop"]);
  }
  // The node ends with its hub; what is still there after a moment is said, then stopped.
  await until(10_000, async () => running().length === 0, 500);
  report.leftovers = running();
  killLeft();
  report.isolation = guard.finish();
  report.finished = new Date().toISOString();
  report.pass = !report.error && report.isolation.pass && report.harnesses.length === opts.harnesses.length && report.harnesses.every((h) => h.pass);
  if (opts.keep) log(`kept: ${root}`);
  else removeRoot();
  if (opts.out) {
    mkdirSync(dirname(resolve(opts.out)), { recursive: true });
    writeFileSync(opts.out, `${JSON.stringify(report, null, 2)}\n`);
  }
  log(`isolation: ${report.isolation.pass ? "PASS" : "FAIL"} (${report.isolation.violations.length} violations, ${opts.guard}); leftovers: ${report.leftovers.length}`);
  log(`${report.pass ? "PASS" : "FAIL"} ${report.harnesses.filter((h) => h.pass).length}/${opts.harnesses.length} on ${report.platform}${opts.out ? `; report: ${opts.out}` : ""}`);
}
process.exit(report.pass ? 0 : 1);
