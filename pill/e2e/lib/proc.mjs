// Child processes the run starts: every one tracked (long-running ones and
// one-shot commands alike, each in its own process group), so nothing
// outlives the run however it ends (a failed lane, a throw, a timeout, Ctrl-C).
//
// Shutdown: the first SIGINT/SIGTERM marks the run aborted (isAborted(),
// abortSignal()), stops every tracked process group, then runs the emergency
// handlers lanes and the runner registered with onAbort() (release Run Cloud
// sessions, write the partial report, scrub the sandbox), all synchronously,
// and only then exits 130 (SIGINT) or 143 (SIGTERM). A second signal skips
// what is left: everything is SIGKILLed and the process exits at once.

import { spawn } from "node:child_process";
import { setMaxListeners } from "node:events";

const live = new Set();
const handlers = [];
const controller = new AbortController();
// Every runCommand listens on it; many at once is expected, not a leak.
setMaxListeners(0, controller.signal);
let hooked = false;
let aborting = false;

const signalGroup = (child, sig) => {
  if (!child?.pid) return;
  try {
    process.kill(-child.pid, sig);
  } catch {
    try {
      child.kill(sig);
    } catch {}
  }
};

/** Blocks the thread for `ms` (no event loop: used only while shutting down). */
const blockFor = (ms) => {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {}
};

function killAll(sig = "SIGKILL") {
  for (const c of live) signalGroup(c, sig);
}

/** Stops every tracked group: SIGTERM, a short grace, then SIGKILL. Synchronous. */
export function stopAllSync(graceMs = 400) {
  if (!live.size) return;
  killAll("SIGTERM");
  blockFor(graceMs);
  killAll("SIGKILL");
}

/**
 * Registers an emergency handler run (synchronously) when the run is aborted
 * by a signal. Lower `order` runs first: Run Cloud releases 10, report 80,
 * sandbox scrub 90. Returns a function that unregisters it.
 */
export function onAbort(fn, { order = 50, name = "handler" } = {}) {
  hookExit();
  const h = { fn, order, name };
  handlers.push(h);
  return () => {
    const i = handlers.indexOf(h);
    if (i >= 0) handlers.splice(i, 1);
  };
}

export const isAborted = () => controller.signal.aborted;
export const abortSignal = () => controller.signal;

/** What the signal handler does; exported so the tests can drive it without a signal. */
export function runAbort(sig = "SIGINT", { exit = true } = {}) {
  if (aborting) {
    killAll("SIGKILL");
    if (exit) process.exit(sig === "SIGTERM" ? 143 : 130);
    return;
  }
  aborting = true;
  try {
    controller.abort(new Error(`aborted by ${sig}`));
  } catch {}
  process.stderr.write(`\npill-e2e: ${sig}: stopping children, releasing sessions, writing the partial report (again to force)\n`);
  stopAllSync();
  for (const h of [...handlers].sort((a, b) => a.order - b.order)) {
    try {
      h.fn(sig);
    } catch (e) {
      process.stderr.write(`pill-e2e: abort handler ${h.name}: ${e?.message ?? e}\n`);
    }
  }
  killAll("SIGKILL");
  if (exit) process.exit(sig === "SIGTERM" ? 143 : 130);
}

function hookExit() {
  if (hooked) return;
  hooked = true;
  process.on("exit", () => killAll("SIGKILL"));
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => runAbort(sig));
}

/** Installs the signal handlers now (the runner calls this before any lane). */
export const installShutdownHandlers = hookExit;

/**
 * Starts a long-running child in its own process group, its output kept (the
 * last `keep` characters) for the report.
 */
export function startProcess(cmd, args, { env, cwd, keep = 200_000, input } = {}) {
  hookExit();
  const child = spawn(cmd, args, { env, cwd, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"], detached: true });
  live.add(child);
  let out = "";
  let err = "";
  const watchers = new Set();
  const feed = () => {
    for (const w of watchers) w();
  };
  child.stdout.on("data", (d) => {
    out = (out + d).slice(-keep);
    feed();
  });
  child.stderr.on("data", (d) => {
    err = (err + d).slice(-keep);
    feed();
  });
  let exited = null;
  const done = new Promise((res) => {
    child.on("exit", (code, signal) => {
      exited = { code, signal };
      live.delete(child);
      feed();
      res(exited);
    });
    child.on("error", (e) => {
      exited = { code: -1, signal: null, error: e.message };
      live.delete(child);
      err += `\n${e.message}`;
      feed();
      res(exited);
    });
  });
  // A child that exits (or closes stdin) before reading what it is given breaks the pipe: that is its answer, never a crash of the run.
  child.stdin?.on("error", () => {});
  if (input !== undefined && input !== null) child.stdin.end(input);
  return {
    child,
    pid: child.pid,
    get stdout() {
      return out;
    },
    get stderr() {
      return err;
    },
    get exited() {
      return exited;
    },
    done,
    /** Waits until `test(stdout, stderr)` is truthy; rejects when the process ends first or time runs out. */
    waitFor(test, ms = 30_000, what = "output") {
      return new Promise((res, rej) => {
        const check = () => {
          let v;
          try {
            v = test(out, err);
          } catch (e) {
            v = null;
          }
          if (v) {
            cleanup();
            res(v);
          } else if (exited) {
            cleanup();
            rej(new Error(`${cmd} stopped (${JSON.stringify(exited)}) before ${what}: ${(err || out).slice(-1500)}`));
          }
        };
        const timer = setTimeout(() => {
          cleanup();
          rej(new Error(`${cmd}: no ${what} in ${ms} ms: ${(err || out).slice(-1500)}`));
        }, ms);
        const cleanup = () => {
          clearTimeout(timer);
          watchers.delete(check);
        };
        watchers.add(check);
        check();
      });
    },
    /** SIGTERM, then SIGKILL after `graceMs`. Signals the whole group. */
    async stop(graceMs = 5_000) {
      if (exited) {
        signalGroup(child, "SIGKILL"); // anything it left in its group
        return exited;
      }
      signalGroup(child, "SIGTERM");
      const t = setTimeout(() => signalGroup(child, "SIGKILL"), graceMs);
      const r = await done;
      clearTimeout(t);
      signalGroup(child, "SIGKILL");
      return r;
    },
  };
}

/**
 * Runs a command to its end: code, stdout, stderr. Never throws on a non-zero
 * exit. The child gets its own process group: on a timeout or an abort the
 * whole group gets SIGTERM, then SIGKILL after `graceMs`, so whatever it
 * started (scale.ts's hub, nodes and clients) goes with it.
 */
export function runCommand(cmd, args, { env, cwd, input, timeoutMs = 120_000, graceMs = 2_000, signal = abortSignal() } = {}) {
  hookExit();
  return new Promise((res) => {
    let child;
    try {
      child = spawn(cmd, args, { env, cwd, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"], detached: process.platform !== "win32" });
    } catch (e) {
      res({ code: -1, stdout: "", stderr: e.message, timedOut: false });
      return;
    }
    live.add(child);
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let aborted = false;
    let killer = null;
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const end = () => {
      signalGroup(child, "SIGTERM");
      killer = setTimeout(() => signalGroup(child, "SIGKILL"), graceMs);
    };
    const t = setTimeout(() => {
      timedOut = true;
      end();
    }, timeoutMs);
    const onAbortSig = () => {
      aborted = true;
      end();
    };
    if (signal) {
      if (signal.aborted) onAbortSig();
      else signal.addEventListener("abort", onAbortSig, { once: true });
    }
    let settled = false;
    const finish = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(t);
      if (killer) clearTimeout(killer);
      signal?.removeEventListener?.("abort", onAbortSig);
      live.delete(child);
      // A child that exited may have left a grandchild in its group.
      if (timedOut || aborted) signalGroup(child, "SIGKILL");
      res({ ...r, timedOut, ...(aborted ? { aborted: true } : {}) });
    };
    child.on("error", (e) => finish({ code: -1, stdout, stderr: stderr + e.message }));
    child.on("close", (code) => finish({ code: code ?? -1, stdout, stderr }));
    // EPIPE / ECONNRESET when the child exits before reading its input: the exit code says what happened.
    child.stdin?.on("error", () => {});
    if (input !== undefined && input !== null) child.stdin.end(input);
  });
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The processes still running that this module started. */
export function liveProcesses() {
  return [...live].map((p) => p.pid);
}
