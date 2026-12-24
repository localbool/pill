// The run's own world: one fresh temp folder holding the hub's data, the
// node's data, a stand-in home and the artifacts, plus free localhost ports.
// Nothing the run starts sees the person's own home, Pill data or PILL_*
// variables.

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";

/** Folders a run must never be placed inside: the person's harness homes and Pill's own data. */
export function protectedRoots(home = homedir()) {
  return [
    ".claude",
    ".codex",
    ".gemini",
    ".config/opencode",
    ".config/muse",
    ".pi",
    ".local/share/pill",
    ".local/share/pill-client-demo",
    ".pill",
    "Library/Application Support/pill.dev",
  ].map((p) => join(home, p));
}

const inside = (child, parent) => {
  const r = relative(parent, child);
  return r === "" || (!!r && !r.startsWith("..") && !isAbsolute(r));
};

/** Throws when `path` is one of the protected folders or inside one. */
export function assertNotProtected(path, home = homedir()) {
  const p = resolve(path);
  for (const root of protectedRoots(home)) {
    if (inside(p, root)) throw new Error(`refusing to use ${p}: it is inside ${root}, which a pill-e2e run must never touch`);
  }
  return p;
}

/**
 * Variables no child of the run may inherit: Pill's own, the scale bench's,
 * and every provider key or harness setting that would point a harness at the
 * person's real account, home or config instead of the sandbox's.
 */
export const SCRUBBED_ENV_PREFIXES = ["PILL_", "SIM_", "ANTHROPIC_", "OPENAI_", "GEMINI_", "GOOGLE_", "CLAUDE", "CODEX_", "OPENCODE_", "MUSE_", "PI_", "TBH_", "AGY_", "OPENROUTER_"];
export const SCRUBBED_ENV_NAMES = ["GH_TOKEN", "GITHUB_TOKEN", "BUN_INSPECT"];

export const scrubbedEnvName = (k) => SCRUBBED_ENV_NAMES.includes(k) || SCRUBBED_ENV_PREFIXES.some((p) => k.startsWith(p));

/** A copy of `env` without the scrubbed variables. */
export function scrubEnv(env = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (!scrubbedEnvName(k)) out[k] = v;
  return out;
}

const taken = new Set();

/** A localhost port nothing listens on now (and this run has not handed out). */
export async function freePort() {
  for (let i = 0; i < 50; i++) {
    const port = await new Promise((res, rej) => {
      const s = createServer();
      s.unref();
      s.on("error", rej);
      s.listen(0, "127.0.0.1", () => {
        const { port } = s.address();
        s.close(() => res(port));
      });
    });
    if (!taken.has(port)) {
      taken.add(port);
      return port;
    }
  }
  throw new Error("no free port");
}

/**
 * @param {{ out?: string|null, keep?: boolean, home?: string }} opts
 */
export function createSandbox({ out = null, keep = false, home = homedir() } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pill-e2e-")));
  assertNotProtected(root, home);
  const artifacts = out ? assertNotProtected(resolve(out), home) : join(root, "artifacts");
  const dirs = {
    root,
    hubData: join(root, "hub-data"),
    nodeData: join(root, "node-data"),
    home: join(root, "home"),
    tmp: join(root, "tmp"),
    artifacts,
  };
  for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
  const sensitive = new Set();
  // A marker unique to this run: any file in a real home that names it was written by this run.
  const marker = root.split("/").pop();
  return {
    ...dirs,
    marker,
    keep,
    /** A child's environment: the person's own minus every PILL_*, SIM_* and provider/harness variable, with home, temp and XDG pointed into the sandbox. */
    env(extra = {}) {
      const env = scrubEnv(process.env);
      Object.assign(env, {
        HOME: dirs.home,
        PILL_NODE_REAL_HOME: dirs.home,
        TMPDIR: dirs.tmp,
        XDG_CONFIG_HOME: join(dirs.home, ".config"),
        XDG_DATA_HOME: join(dirs.home, ".local/share"),
        XDG_STATE_HOME: join(dirs.home, ".local/state"),
        XDG_CACHE_HOME: join(dirs.home, ".cache"),
        PILL_E2E_RUN: marker,
      });
      return { ...env, ...extra };
    },
    /** A path holding a copied live credential: removed by every cleanup, --keep or not. */
    markSensitive(path) {
      sensitive.add(path);
    },
    get sensitive() {
      return [...sensitive];
    },
    /** A fresh sub-folder of the sandbox. */
    dir(...parts) {
      const d = join(root, ...parts);
      mkdirSync(d, { recursive: true });
      return d;
    },
    /**
     * Removes the sandbox (unless --keep and not `force`). Copied live
     * credentials go every time: with --keep only they are scrubbed.
     */
    cleanup({ force = false } = {}) {
      // Retries: a child that just exited can still be closing files in the folder (ENOTEMPTY / EBUSY).
      const rm = (p) => rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
      for (const p of sensitive) rm(p);
      if (keep && !force) return false;
      rm(root);
      return true;
    },
  };
}
