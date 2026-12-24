// Calls a sandbox plugin exactly as pill-hub does (crates/hub/src/sandboxes.rs
// `call_env`): a cleared environment holding PATH, HOME, TMPDIR and LANG
// alone (the run's own, never the person's), plus the credential as
// PILL_SANDBOX_CREDENTIAL and under the one name `describe.secrets` gives
// when it gives exactly one; the plugin in a process group of its own,
// killed whole when the call ends; at most 4 MiB of stdout (more is a
// refused answer, as the hub refuses it) and of stderr; the answer is the
// LAST non-empty stdout line, parsed as JSON, and nothing else.
//
// Each call has the hub's own deadline for its command (`HUB_WITHIN`): a
// read, stop, kill, destroy or endpoint gets 30 s, as the hub's
// `CALL_WITHIN`; one that does not answer in it fails as it would under the
// hub. Every call's elapsed time is kept (`stats.slowest`).
//
// Every call is checked for the secrets the run holds: one printed back is
// a leak (the hub drops such an answer), counted for the security category.
//
// Blocking: a static run (no --live) refuses every call that makes, wakes,
// stops or removes anything; an aborting run refuses what makes or wakes
// anything (the sweep still destroys). Calls in flight are tracked, so an
// abort lets a `create` settle (its id reaches the ledger) instead of
// killing it, and knows what never settled.

import { spawn } from "node:child_process";

export const OUTPUT_MOST = 4 * 1024 * 1024;
export const DESCRIBE_WITHIN_MS = 2_000;
export const CALL_WITHIN_MS = 30_000;
export const CREATE_WITHIN_MS = 180_000;
export const BASELINE = ["PATH", "HOME", "TMPDIR", "LANG"];

/** The hub's deadline for a command (sandboxes.rs): what a call is held to unless it asks for its own (exec, sweeps). */
export function hubWithin(args) {
  const what = args[0] === "warm" ? `warm ${args[1]}` : args[0];
  switch (what) {
    case "describe":
      return 5_000; // DESCRIBE_AT_WORK; the spec's 2 s is checked by conformance
    case "create":
      return CREATE_WITHIN_MS; // the hub's 180 s, given to the plugin as PILL_SANDBOX_TIMEOUT_S
    case "resume":
      return 120_000; // the hub's 120 s (the plugin answers 3 s before)
    case "warm save":
      return 600_000;
    case "exec":
    case "sync":
      return 300_000; // the hub gives these their own (UPLOAD_WITHIN, EXEC_WITHIN, a sync's)
    default:
      return CALL_WITHIN_MS; // status, stop, kill, destroy, endpoint, count, list, warm list, warm delete
  }
}

/** Commands that make, wake, stop or remove something at the provider. */
export const MUTATING = new Set(["create", "warm save", "warm delete", "resume", "stop", "kill", "destroy"]);
/** Commands an aborting run refuses: nothing new is made or woken, and no new work starts in a sandbox. */
export const ABORT_BLOCKED = new Set(["create", "warm save", "resume", "exec", "sync", "endpoint"]);
/** Of those, what an abort lets settle rather than kill: a create's id must reach the ledger. */
export const SETTLE_ON_ABORT = new Set(["create", "warm save", "resume"]);

const groups = new Set();
let hooked = false;
const killGroup = (pid, sig = "SIGKILL") => {
  try {
    process.kill(-pid, sig);
  } catch {}
};
function hook() {
  if (hooked) return;
  hooked = true;
  process.on("exit", () => {
    for (const pid of groups) killGroup(pid);
  });
}

/** The process groups of plugin calls still running (tests check it is empty after a run). */
export const liveGroups = () => [...groups];

/** The hub's parse: the last non-empty stdout line, as JSON, or null (an earlier JSON line counts for nothing). */
export function lastJson(text) {
  const lines = String(text).split("\n").map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return null;
  try {
    const v = JSON.parse(lines[lines.length - 1]);
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

const refused = (why) => ({ code: -1, signal: null, stdout: "", stderr: "", stdoutBytes: Buffer.alloc(0), json: { error: { code: "blocked", message: why } }, leaked: false, ms: 0, timedOut: false, cut: false, blocked: true, error: why });

/**
 * @param {string} program absolute path of pill-sandbox-<name>
 * @param {{ baseEnv: Record<string,string>, credential?: string|null, secretNames?: string[], secrets: ReturnType<import('./secrets.mjs').createSecretBox>, ledger?: ReturnType<import('./sweep.mjs').createLedger>|null, label?: string, staticRun?: boolean }} opts
 */
export function createPlugin(program, { baseEnv, credential = null, secretNames = [], secrets, ledger = null, label = "plugin", staticRun = false }) {
  hook();
  const stats = { calls: 0, leaks: [], byCommand: {}, slowest: {}, overHub: [] };
  const inflight = new Map(); // pid -> { what, args, promise }
  const plugin = {
    program,
    label,
    stats,
    described: null,
    secretNames,
    /** A static run: nothing is made, woken, stopped or removed (probes of undeclared commands on ids that are not there aside). */
    staticRun,
    /** Set once the run is aborting: nothing new is made or woken; the sweep still destroys. */
    aborting: false,
    setSecretNames(names) {
      plugin.secretNames = Array.isArray(names) ? names.filter((n) => typeof n === "string") : [];
    },
    env(extra = {}) {
      const env = {};
      for (const k of BASELINE) if (baseEnv[k] !== undefined) env[k] = baseEnv[k];
      Object.assign(env, extra);
      if (credential) {
        env.PILL_SANDBOX_CREDENTIAL = credential;
        if (plugin.secretNames.length === 1) env[plugin.secretNames[0]] = credential;
      }
      return env;
    },
    /** Calls still running, by command. */
    inflight() {
      return [...inflight.values()].map((c) => c.what);
    },
    /** Waits until every in-flight call of these commands has settled, or `ms` passes. Returns what is still running. */
    async settle(ms, which = SETTLE_ON_ABORT) {
      const end = Date.now() + ms;
      for (;;) {
        const left = [...inflight.values()].filter((c) => which.has(c.what));
        if (!left.length) return [];
        if (Date.now() > end) return left.map((c) => c.what);
        await Promise.race([Promise.allSettled(left.map((c) => c.promise)), new Promise((r) => setTimeout(r, Math.min(1000, Math.max(0, end - Date.now()))))]);
      }
    },
    /** On abort: refuse what makes or wakes, and end in-flight execs (a job's look or start), never a create. */
    abort() {
      plugin.aborting = true;
      for (const [pid, c] of inflight) if (c.what === "exec") killGroup(pid);
    },
    /**
     * One call. Never throws on a non-zero exit.
     * `probe: true` lets a static run send a mutating command (an undeclared
     * command's probe, a forced error on an id that is not there).
     */
    call(args, { stdin = null, timeoutMs = null, extraEnv = {}, noCredential = false, probe = false } = {}) {
      const what = args[0] === "warm" ? `warm ${args[1]}` : args[0];
      stats.calls++;
      stats.byCommand[what] = (stats.byCommand[what] ?? 0) + 1;
      if (plugin.staticRun && MUTATING.has(what) && !probe) return Promise.resolve(refused(`a static run (no --live) never sends ${what}`));
      if (plugin.aborting && ABORT_BLOCKED.has(what)) return Promise.resolve(refused(`the run is aborting: no ${what}`));
      const within = timeoutMs ?? hubWithin(args);
      // As the hub: the long calls are told their time (PILL_SANDBOX_TIMEOUT_S), so they answer before it is up.
      const told = { create: "180", resume: "120", "warm save": "600" }[what];
      if (told && extraEnv.PILL_SANDBOX_TIMEOUT_S === undefined) extraEnv = { ...extraEnv, PILL_SANDBOX_TIMEOUT_S: told };
      const t0 = Date.now();
      let child;
      const env = noCredential
        ? (() => {
            const e = {};
            for (const k of BASELINE) if (baseEnv[k] !== undefined) e[k] = baseEnv[k];
            return { ...e, ...extraEnv };
          })()
        : plugin.env(extraEnv);
      try {
        child = spawn(program, args, { env, stdio: [stdin === null ? "ignore" : "pipe", "pipe", "pipe"], detached: true });
      } catch (e) {
        return Promise.resolve({ code: -1, signal: null, stdout: "", stderr: "", stdoutBytes: Buffer.alloc(0), json: null, leaked: false, ms: 0, timedOut: false, cut: false, error: `${program} could not be run: ${e.message}` });
      }
      const promise = new Promise((res) => {
        if (child.pid) groups.add(child.pid);
        const out = [];
        const err = [];
        let outN = 0;
        let errN = 0;
        let cut = false;
        child.stdout.on("data", (d) => {
          if (outN + d.length > OUTPUT_MOST) {
            cut = true;
            d = d.subarray(0, Math.max(0, OUTPUT_MOST - outN));
          }
          outN += d.length;
          if (d.length) out.push(d);
        });
        child.stderr.on("data", (d) => {
          if (errN >= OUTPUT_MOST) return;
          d = d.subarray(0, OUTPUT_MOST - errN);
          errN += d.length;
          err.push(d);
        });
        let timedOut = false;
        const timer = setTimeout(() => {
          timedOut = true;
          if (child.pid) killGroup(child.pid);
        }, within);
        let done = false;
        const finish = (code, signal, error) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          // The hub kills the whole group when a call ends: nothing a plugin started (but setsid'd) outlives it.
          if (child.pid) {
            killGroup(child.pid);
            groups.delete(child.pid);
            inflight.delete(child.pid);
          }
          const ms = Date.now() - t0;
          stats.slowest[what] = Math.max(stats.slowest[what] ?? 0, ms);
          const stdoutBytes = Buffer.concat(out);
          const stdout = stdoutBytes.toString("utf8");
          const stderr = Buffer.concat(err).toString("utf8");
          // As the hub: more than 4 MiB of stdout is no answer at all.
          const json = cut ? null : lastJson(stdout);
          // A given secret (the credential) anywhere, in its JSON too (`\u…` escapes decoded), or any secret on stderr, is a leak.
          const leaked = secrets.leaks(stdout) || secrets.leaksAny(stderr) || (json !== null && secrets.leaks(JSON.stringify(json)));
          if (leaked) stats.leaks.push({ command: what, where: secrets.leaksAny(stderr) ? "stderr" : "stdout" });
          if (ledger) {
            if (what === "create") {
              if (code === 0 && json && typeof json.id === "string") ledger.onCreate(json.id, args);
              // No id back from a create that may have made one: timed out, killed, or an exit 0 with no usable answer.
              else if (timedOut || signal || (code === 0 && !json?.id) || cut) ledger.onUnaccounted(args, timedOut ? "timed out" : signal ? `killed (${signal})` : "no id in its answer");
            }
            if (what === "destroy" && code === 0 && json?.state === "destroyed") ledger.onDestroy(args[args.indexOf("--") + 1]);
            if (what === "warm save") {
              const name = args[args.indexOf("--name") + 1];
              if (code !== 0 || !json || json.error) ledger.noteWarm(name, { uncertain: timedOut || !!signal || plugin.errorCode({ json }) === "timeout" });
            }
          }
          res({ code, signal, stdout, stderr, stdoutBytes, json, leaked, ms, timedOut, cut, within, ...(error ? { error } : {}) });
        };
        child.on("error", (e) => finish(-1, null, e.message));
        // `close`, not `exit`: every byte read. A setsid'd grandchild holding the pipes is cut by the group kill on timeout.
        child.on("close", (code, signal) => finish(code, signal));
        // It exited and something it started still holds its output open: the hub waits a moment, then goes on.
        child.on("exit", (code, signal) => setTimeout(() => finish(code, signal), 2_000).unref());
        if (stdin !== null) {
          child.stdin.on("error", () => {});
          child.stdin.end(stdin);
        }
      });
      if (child.pid) inflight.set(child.pid, { what, args, promise });
      return promise;
    },
    async describe() {
      const r = await plugin.call(["describe"]);
      plugin.described = r.json;
      if (r.json && Array.isArray(r.json.secrets)) plugin.setSecretNames(r.json.secrets);
      return r;
    },
    /** Why a call gave no answer, in the words a check fails with (secrets redacted). */
    why(args, r) {
      const within = r.within ?? hubWithin(args);
      if (r.blocked) return r.error;
      if (r.timedOut) return `did not answer within ${Math.round(within / 1000)} s (the hub's limit for it)`;
      if (r.cut) return `printed more than ${OUTPUT_MOST / 1024 / 1024} MiB on stdout (the hub refuses that answer)`;
      if (r.json?.error) return `${r.json.error.code}: ${r.json.error.message ?? ""}`;
      if (r.code === 0 && !r.json) return "exit 0 but its last stdout line is not a JSON object (the hub reads that line alone)";
      return `exit ${r.code}${r.error ? ` (${r.error})` : ""}: ${(r.stderr || r.stdout).slice(-400)}`;
    },
    /** A call that must answer JSON with exit 0 within the hub's limit: the answer, or throws a redacted error. */
    async ok(args, opts = {}) {
      const r = await plugin.call(args, opts);
      if (r.code !== 0 || !r.json || r.json.error || r.cut) {
        const e = new Error(secrets.redact(`${label} ${args[0] === "warm" ? `warm ${args[1]}` : args[0]}: ${plugin.why(args, r)}`));
        e.result = r;
        e.code = r.json?.error?.code ?? null;
        throw e;
      }
      return r.json;
    },
    errorCode(r) {
      const c = r?.json?.error?.code;
      return typeof c === "string" ? c.trim().toLowerCase() : null;
    },
    fields() {
      return plugin.described?.fields ?? {};
    },
    capabilities() {
      return plugin.described?.capabilities ?? {};
    },
    createOptions() {
      return Array.isArray(plugin.described?.create) ? plugin.described.create : [];
    },
    resources() {
      const r = plugin.described?.resources;
      return r && typeof r === "object" ? r : null;
    },
    /** Follows `list` / `warm list` through its pages, as the hub does (5,000 items, 500 pages, 60 s). */
    async follow(base, key) {
      const items = [];
      let cursor = null;
      const end = Date.now() + 60_000;
      for (let pages = 0; pages < 500; pages++) {
        if (Date.now() > end) throw new Error(`${base.join(" ")}: its pages took more than 60 s`);
        const a = await plugin.ok(cursor ? [...base, "--cursor", cursor] : base);
        if (!Array.isArray(a[key])) throw new Error(`${base.join(" ")}: no \`${key}\` list`);
        items.push(...a[key]);
        if (items.length > 5000) throw new Error(`${base.join(" ")}: more than 5,000 items`);
        if (a.next === null || a.next === undefined) return { items, pages: pages + 1 };
        if (typeof a.next !== "string" || a.next === cursor) throw new Error(`${base.join(" ")}: \`next\` is not a new cursor`);
        cursor = a.next;
      }
      throw new Error(`${base.join(" ")}: more than 500 pages`);
    },
  };
  return plugin;
}
