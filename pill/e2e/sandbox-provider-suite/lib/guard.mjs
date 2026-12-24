// The suite's safety guard. A run only ever touches:
//   - one fresh folder it makes under the system temp folder (or under a
//     --data-dir that is itself under it), named pill-spsuite-*;
//   - a hub of its own on 127.0.0.1, every address it reads checked loopback;
//   - the provider account the credential names (and only in --live).
// It refuses to start when pointed at anything else: a data folder outside
// the temp folder, Pill's live data or a harness home, or a hub address that
// is not loopback (hub.tail, app.pill.link, a tailnet, any public host).

import { realpathSync, existsSync, readdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { assertNotProtected, protectedRoots } from "../../lib/sandbox.mjs";

export const RUN_DIR_PREFIX = "pill-spsuite-";

const inside = (child, parent) => {
  const r = relative(parent, child);
  return r === "" || (!!r && !r.startsWith("..") && !isAbsolute(r));
};

const real = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

/** The temp roots a run may live under: the OS temp folder (resolved) and /tmp. */
export function tempRoots() {
  const roots = new Set([real(tmpdir()), resolve(tmpdir())]);
  if (process.platform !== "win32") {
    roots.add("/tmp");
    roots.add(real("/tmp"));
  }
  return [...roots];
}

/** Where Pill keeps live data on this machine: a run must never be placed in or above it. */
export function liveDataDirs(home = homedir(), env = process.env) {
  const dirs = [...protectedRoots(home)];
  for (const k of ["PILL_HUB_DATA", "PILL_NODE_DATA", "PILL_DATA_DIR"]) if (env[k]) dirs.push(resolve(env[k]));
  return dirs;
}

/**
 * Throws unless `dir` is a folder a run may make its world in: under a temp
 * root (never the temp root itself), not in or above live Pill data or a
 * harness home, and, when it already exists, empty or a pill-spsuite folder.
 */
export function assertSafeDataDir(dir, { home = homedir(), env = process.env } = {}) {
  if (!dir) throw new Error("no data folder");
  const p = real(dir);
  assertNotProtected(p, home);
  for (const live of liveDataDirs(home, env)) {
    if (inside(p, live) || inside(real(live), p)) throw new Error(`refusing ${p}: it is or holds live Pill data (${live})`);
  }
  const roots = tempRoots();
  if (!roots.some((r) => inside(p, r))) throw new Error(`refusing ${p}: a run's data folder must be under the temp folder (${roots.join(" or ")}), never a real one`);
  if (roots.includes(p)) throw new Error(`refusing ${p}: the temp folder itself is not a run's folder`);
  if (inside(home, p)) throw new Error(`refusing ${p}: it holds the home folder`);
  if (existsSync(p)) {
    const base = p.split("/").pop() ?? "";
    const entries = readdirSync(p);
    if (entries.length && !base.startsWith(RUN_DIR_PREFIX)) throw new Error(`refusing ${p}: it is not empty and not a ${RUN_DIR_PREFIX}* run folder`);
  }
  return p;
}

/**
 * Throws unless `dir` may hold the scorecard: never inside (or holding) a
 * harness home or live Pill data. Unlike the run's folder it may be anywhere
 * else (a CI artifacts folder). Returns the resolved path.
 */
export function assertSafeOutDir(dir, { home = homedir(), env = process.env } = {}) {
  const p = real(dir);
  assertNotProtected(p, home);
  for (const live of liveDataDirs(home, env)) {
    if (inside(p, live) || inside(real(live), p)) throw new Error(`refusing --out ${p}: it is or holds live Pill data (${live})`);
  }
  return p;
}

/** Hosts a run's hub address may never name (live production and the owner's tailnet). */
export const PRODUCTION_HOSTS = [/\.tail$/i, /(^|\.)pill\.link$/i, /(^|\.)pill\.dev$/i, /\.ts\.net$/i, /(^|\.)boat\.dev$/i];

/**
 * Throws unless `addr` (a URL, or host:port as the hub writes clients.addr)
 * is on the loopback interface. A production host is named as such.
 */
export function assertLoopbackHub(addr) {
  const text = String(addr ?? "").trim();
  if (!text) throw new Error("no hub address");
  let host;
  try {
    host = new URL(/^[a-z]+:\/\//i.test(text) ? text : `ws://${text}`).hostname;
  } catch {
    throw new Error("refusing a hub address that is not a URL or host:port");
  }
  host = host.replace(/^\[|\]$/g, "");
  if (PRODUCTION_HOSTS.some((re) => re.test(host))) throw new Error(`refusing ${host}: a live production hub; the suite runs only against a hub of its own on 127.0.0.1`);
  const loop = host === "127.0.0.1" || host === "::1" || host === "localhost" || /^127\.\d+\.\d+\.\d+$/.test(host);
  if (!loop) throw new Error(`refusing ${host}: the suite's hub is only ever on the loopback interface`);
  return text;
}

/** Environment variables naming a hub that the suite refuses to inherit (they are scrubbed, and their presence said). */
export const HUB_ENV = ["PILL_HUB", "PILL_HUB_URL", "PILL_HUB_DATA", "PILL_NODE_DATA", "PILL_DATA_DIR"];

/** What the guard saw in the environment, for the report: names only, never values. */
export function environmentNotes(env = process.env) {
  return HUB_ENV.filter((k) => env[k]).map((k) => `${k} is set in the caller's environment and is scrubbed from every child`);
}

/** Folder for a hub's data within a run: always the run's own. */
export function hubDataOf(runRoot) {
  return join(runRoot, "hub-data");
}
