// The one host of the real-binary crash-resume system test (`../real-stack-crash.system.ts`): a tear `js()` host whose
// app is the real stack (`real-stack-driver.ts`): the real `pill-hub`, a real paired node and two real `@pill/sync`
// engines, each a process or a socket of its own, running in real time.
//
// Real processes cannot run on tear's virtual clock, so the host stays out of their way: it is a Ring-2-only host (no
// native shim and no virtual time in the processes it starts), and it reaches the stack only through synchronous calls
// to the driver (`node real-stack-driver.js start | call`, through the unhooked `Bun.spawnSync`). Each call returns
// once the stack has settled at its barrier, so the host is quiet the moment a call returns and every exchange tear
// records (the action's reply, the snapshot) is the stack's normalized, settled state: a run replays from its token.
//
// The driver runs from the package's build (`npm run build`: `dist/test/system/real-stack-driver.js`) on Node.js
// (`PILL_TEAR_NODE`, else `node` on PATH), with the binaries `PILL_HUB_BIN` and `PILL_STAND_IN_NODE_BIN` (else
// pill/target/release's). Every host process imports the whole test file, so nothing here runs at load.

import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { js, rawNet } from "@anomaly/tear/host/js";
import type { JsHost } from "@anomaly/tear/host/js";

import type { StackAction, StackReply, StackSnap } from "./real-stack-driver.js";

export type { DeviceName, DeviceSnap, HubSnap, SeededThread, StackAction, StackReply, StackSnap, ViewSnap } from "./real-stack-driver.js";

/** The planted bug: a SIGKILL of the hub loses the step of writes before it (see `real-stack-driver.ts`). */
export const BUG = "hub-acks-before-durable";

const here = dirname(fileURLToPath(import.meta.url));
/** The package's folder, whether this runs from `test/system` (tear, through Bun) or from its build. */
const PKG = resolve(here, here.includes("/dist/") ? "../../.." : "../..");
export const DRIVER = resolve(PKG, "dist/test/system/real-stack-driver.js");

/** The stack a trial runs: where its driver listens. */
export interface StackHandle {
  dir: string;
}

type SpawnSync = (opts: { cmd: string[]; env?: Record<string, string>; stdout?: "pipe"; stderr?: "pipe"; timeout?: number }) => {
  exitCode: number | null;
  stdout: Uint8Array;
  stderr: Uint8Array;
};

/** This process's environment without tear's own variables (its native shim, its clock), for the driver. */
function driverEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (name.startsWith("TEAR_") || name === "LD_PRELOAD" || name.startsWith("DYLD_") || name === "BUN_OPTIONS" || name === "NODE_OPTIONS") continue;
    env[name] = value;
  }
  return env;
}

/** Runs the driver once, synchronously, and reads the one JSON line it prints. */
function driver(args: string[], timeoutMs: number): any {
  const spawnSync = rawNet.spawnSync as unknown as SpawnSync | undefined;
  if (!spawnSync) throw new Error("the real-stack host runs on Bun (Bun.spawnSync)");
  if (!existsSync(DRIVER)) throw new Error(`no ${DRIVER}: build the package first (npm run build)`);
  const node = process.env["PILL_TEAR_NODE"] || "node";
  const run = spawnSync({ cmd: [node, DRIVER, ...args], env: driverEnv(), stdout: "pipe", stderr: "pipe", timeout: timeoutMs });
  const out = new TextDecoder().decode(run.stdout).trim().split("\n").pop() ?? "";
  if (run.exitCode !== 0 || out === "") {
    throw new Error(`real-stack driver ${args[0]} failed (exit ${run.exitCode}): ${out}\n${new TextDecoder().decode(run.stderr).slice(-2000)}`);
  }
  const answer = JSON.parse(out);
  if (answer && typeof answer === "object" && "error" in answer) throw new Error(`real-stack driver ${args[0]}: ${answer.error}`);
  return answer;
}

function call(stack: StackHandle, msg: unknown, timeoutMs = 90_000): any {
  return driver(["call", stack.dir, JSON.stringify(msg)], timeoutMs);
}

const host: JsHost<StackHandle, StackAction, StackSnap> = js<StackHandle, StackAction, StackSnap>({
  start: (ctx) => driver(["start", ...(ctx.bug ? ["--bug", ctx.bug] : [])], 150_000) as StackHandle,
  act: (stack, a) => call(stack, { op: "act", action: a }) as StackReply,
  observe: (stack) => call(stack, { op: "observe" }) as StackSnap,
  stop: (stack) => {
    call(stack, { op: "stop" }, 60_000);
  },
});
// Ring 2 only: tear's native shim (virtual time, strict network) stays out of this host and of every process it starts.
(host as unknown as { ring2Only: boolean }).ring2Only = true;

export const realStackHost = host;
