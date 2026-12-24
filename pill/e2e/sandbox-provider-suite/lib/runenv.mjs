// The run's own world: one fresh pill-spsuite-* folder under the temp folder
// (checked by the guard), holding the test hub's data (fresh SQLite record,
// fresh keys.db), the node's data, a stand-in HOME, TMPDIR, the plugins the
// run copies in (the mock and its fault knobs live beside each copy) and the
// artifacts. Children get the person's environment without any PILL_*,
// provider or harness variable (pill/e2e/lib/sandbox.mjs scrubEnv), with
// HOME, TMPDIR and XDG_* pointed into the run.

import { copyFileSync, chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { scrubEnv } from "../../lib/sandbox.mjs";
import { RUN_DIR_PREFIX, assertSafeDataDir } from "./guard.mjs";

const here = dirname(fileURLToPath(import.meta.url));
export const SUITE_ROOT = resolve(here, "..");
export const MOCK_PLUGIN = join(SUITE_ROOT, "mock", "pill-sandbox-mock.mjs");
export const PROBE_PY = join(SUITE_ROOT, "mock", "probe-server.py");
export const PROBE_MJS = join(SUITE_ROOT, "mock", "probe-server.mjs");

export function createRunEnv({ dataDir = null, keep = false, runId, credentialEnv = null } = {}) {
  const parent = dataDir ? assertSafeDataDir(dataDir) : tmpdir();
  if (dataDir) mkdirSync(parent, { recursive: true });
  const root = assertSafeDataDir(mkdtempSync(join(parent, `${RUN_DIR_PREFIX}${runId}-`)));
  const dirs = {
    root,
    hubData: join(root, "hub-data"),
    nodeData: join(root, "node-data"),
    home: join(root, "home"),
    tmp: join(root, "tmp"),
    plugins: join(root, "plugins"),
    artifacts: join(root, "artifacts"),
  };
  for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
  const marker = root.split("/").pop();
  const env = {
    ...dirs,
    marker,
    keep,
    /** A child's environment: scrubbed, HOME / TMPDIR / XDG_* in the run. */
    env(extra = {}) {
      const e = scrubEnv(process.env);
      Object.assign(e, {
        HOME: dirs.home,
        PILL_NODE_REAL_HOME: dirs.home,
        TMPDIR: dirs.tmp,
        LANG: process.env.LANG || "C.UTF-8",
        XDG_CONFIG_HOME: join(dirs.home, ".config"),
        XDG_DATA_HOME: join(dirs.home, ".local/share"),
        XDG_STATE_HOME: join(dirs.home, ".local/state"),
        XDG_CACHE_HOME: join(dirs.home, ".cache"),
        PILL_E2E_RUN: marker,
      });
      // The variable --credential-env names (a provider's key, whatever its name) reaches no child but the plugin,
      // which is given the key itself, as the hub gives it: not the hub, its node, plugin test or --ui-smoke.
      if (credentialEnv) delete e[credentialEnv];
      return { ...e, ...extra };
    },
    dir(...parts) {
      const d = join(root, ...parts);
      mkdirSync(d, { recursive: true });
      return d;
    },
    /**
     * A copy of the bundled mock plugin in a folder of its own (its state and
     * fault knobs beside it). Returns its path and a `faults(obj)` setter.
     */
    mockPlugin(name, faults = {}) {
      const d = env.dir("plugins", name);
      const program = join(d, "pill-sandbox-mock");
      copyFileSync(MOCK_PLUGIN, program);
      chmodSync(program, 0o755);
      mkdirSync(join(d, "mock-state"), { recursive: true });
      const setFaults = (f) => writeFileSync(join(d, "mock-state", "faults.json"), JSON.stringify(f ?? {}));
      setFaults(faults);
      return { program, dir: d, state: join(d, "mock-state"), faults: setFaults };
    },
    /** Removes the run's folder (unless --keep). Secrets were never written into it. */
    cleanup({ force = false } = {}) {
      // The hub's key store holds the provider's key: it goes every time.
      for (const f of ["keys.db", "keys.db-wal", "keys.db-shm", "local.key"]) {
        const p = join(dirs.hubData, f);
        if (existsSync(p)) rmSync(p, { force: true });
      }
      if (keep && !force) return false;
      rmSync(root, { recursive: true, force: true });
      return true;
    },
  };
  return env;
}
