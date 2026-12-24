// pill-link/cf's real Worker and HubRelay Durable Object in local `wrangler dev` (workerd), under the instrumented
// entry (cf-overlay/). `cfDir` is a throwaway checkout's `cf/` with its `npm ci` done (boat.sh makes one at the pinned
// commit); the overlay is copied to `cf/bench/` there, and nothing of pill-link's own files changes.

import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const OVERLAY = fileURLToPath(new URL("../cf-overlay/", import.meta.url));

/** A port free on 127.0.0.1 now. */
export function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

/** Copies the overlay into `cfDir/bench/`. */
export function installOverlay(cfDir) {
  const to = join(cfDir, "bench");
  mkdirSync(to, { recursive: true });
  for (const f of readdirSync(OVERLAY)) copyFileSync(join(OVERLAY, f), join(to, f));
  return to;
}

export class Workerd {
  /**
   * Starts `wrangler dev` on `port`, with `publicUrl` as PILL_LINK_PUBLIC_URL (the origin hubs sign: the address the
   * hub dials, its proxy's).
   */
  static async start(cfDir, { port, publicUrl }) {
    installOverlay(cfDir);
    const persist = mkdtempSync(join(tmpdir(), "pill-bench-wrangler-"));
    const args = [
      "wrangler",
      "dev",
      "--config",
      "bench/wrangler.bench.toml",
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--var",
      `PILL_LINK_PUBLIC_URL:${publicUrl}`,
      "--persist-to",
      persist,
      "--show-interactive-dev-session=false",
    ];
    const child = spawn("npx", args, {
      cwd: cfDir,
      env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false", WRANGLER_LOG: "warn", NO_COLOR: "1" },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    let log = "";
    const take = (d) => {
      log += String(d);
      if (log.length > 200_000) log = log.slice(-100_000);
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    const base = `http://127.0.0.1:${port}`;
    const end = Date.now() + 120_000;
    for (;;) {
      try {
        const r = await fetch(`${base}/healthz`);
        if (r.ok) break;
      } catch {
        // not yet
      }
      if (child.exitCode !== null || Date.now() > end) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {}
        throw new Error(`wrangler dev did not start:\n${log.slice(-4000)}`);
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    const w = new Workerd(child, base, persist);
    w.logTail = () => log.slice(-4000);
    return w;
  }

  constructor(child, base, persist) {
    this.child = child;
    this.base = base;
    this.persist = persist;
  }

  async online(hubId) {
    try {
      const r = await fetch(`${this.base}/v1/hub/${hubId}/status`);
      return r.ok && (await r.json()).online === true;
    } catch {
      return false;
    }
  }

  async metrics(hubId) {
    const r = await fetch(`${this.base}/__bench_metrics?hub=${hubId}`);
    if (!r.ok) throw new Error(`bench metrics: ${r.status}`);
    return r.json();
  }

  /**
   * The object's counts once it could hibernate (no timer pending: `timers_pending` 0), so its billable time includes
   * whatever kept it up past the transfer's last frame. Read as they stand after `mostMs` (`idle: false`).
   */
  async metricsWhenIdle(hubId, mostMs = 5000) {
    const end = Date.now() + mostMs;
    for (;;) {
      const m = await this.metrics(hubId);
      if (!m.instrumented?.timers || m.timers_pending === 0) return { ...m, idle: true };
      if (Date.now() > end) return { ...m, idle: false };
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  /** The overlay's Worker-side R2 offload counts (Rung 4). */
  async blobMetrics() {
    const r = await fetch(`${this.base}/__bench_blob_metrics`);
    if (!r.ok) throw new Error(`blob metrics: ${r.status}`);
    return r.json();
  }

  async blobReset() {
    const r = await fetch(`${this.base}/__bench_blob_reset`);
    if (!r.ok) throw new Error(`blob reset: ${r.status}`);
  }

  async reset(hubId) {
    const r = await fetch(`${this.base}/__bench_reset?hub=${hubId}`);
    if (!r.ok) throw new Error(`bench reset: ${r.status}`);
  }

  async stop() {
    if (this.child.exitCode === null) {
      const ended = new Promise((r) => this.child.once("exit", r));
      try {
        process.kill(-this.child.pid, "SIGTERM");
      } catch {}
      const t = setTimeout(() => {
        try {
          process.kill(-this.child.pid, "SIGKILL");
        } catch {}
      }, 5000);
      await ended;
      clearTimeout(t);
    }
    rmSync(this.persist, { recursive: true, force: true });
  }
}
