// The real web app against a real hub, for the browser lanes: the app's own
// demo server (client/app/demo/run.mjs: `pill-hub run`, a stand-in node, a
// seeded workspace, the built app and its feed), started on a free port with
// its folder inside the sandbox.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PILL_ROOT } from "./hub.mjs";
import { startProcess } from "./proc.mjs";
import { freePort } from "./sandbox.mjs";

export const APP_DIR = join(PILL_ROOT, "client/app");

/** What the demo needs that may not be built. */
export function appPrereqs() {
  const missing = [];
  if (!existsSync(join(APP_DIR, "dist/index.html"))) missing.push("client/app/dist (npm -C client/app ci && npm -C client/app run build)");
  if (!existsSync(join(PILL_ROOT, "target/release/pill-hub"))) missing.push("target/release/pill-hub");
  if (!existsSync(join(PILL_ROOT, "target/release/examples/stand_in_node"))) missing.push("target/release/examples/stand_in_node");
  return missing;
}

/**
 * @param {ReturnType<import('./sandbox.mjs').createSandbox>} sandbox
 * @param {{ threads?: number, long?: number, entries?: number, bare?: boolean, name?: string, readyMs?: number }} opts
 */
export async function startApp(sandbox, { threads = 0, long = 0, entries = 2000, bare = false, name = "app", readyMs = 600_000 } = {}) {
  const port = await freePort();
  const dir = sandbox.dir(name);
  const args = [join(APP_DIR, "demo/run.mjs"), "--port", String(port), "--dir", dir, "--threads", String(threads)];
  if (long) args.push("--long", String(long), "--entries", String(entries));
  if (bare) args.push("--bare");
  const t0 = Date.now();
  const proc = startProcess(process.execPath, args, { env: sandbox.env(), cwd: APP_DIR });
  await proc.waitFor((out) => out.includes("app: http") && (!long || out.includes("long: ready")), readyMs, "app: http");
  const world = existsSync(join(dir, "seeded.json")) ? JSON.parse(readFileSync(join(dir, "seeded.json"), "utf8")) : {};
  return {
    url: `http://127.0.0.1:${port}/`,
    port,
    dir,
    hubData: join(dir, "hub"),
    world,
    seedMs: Date.now() - t0,
    proc,
    async stop() {
      await proc.stop(5_000);
    },
  };
}
