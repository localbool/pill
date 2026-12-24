// The benchmark's handle on the RTT/jitter proxy child process (lib/proxy.mjs).

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const PROXY = fileURLToPath(new URL("./proxy.mjs", import.meta.url));

/** The named network profiles, in ms: `rttMs` ± `jitterMs` (one RTT sample falls within rttMs ± jitterMs). */
export const PROFILES = {
  lan: { rttMs: 1, jitterMs: 0.2 },
  "tailscale-local": { rttMs: 5, jitterMs: 1 },
  "tailscale-wan": { rttMs: 25, jitterMs: 3 },
  "pill-link-eu": { rttMs: 30, jitterMs: 5 },
  "pill-link-dubai": { rttMs: 160, jitterMs: 20 },
};

export class Proxy {
  static async start() {
    const child = spawn(process.execPath, [PROXY], { stdio: ["pipe", "pipe", "inherit"] });
    const p = new Proxy(child);
    return p;
  }

  constructor(child) {
    this.child = child;
    this.n = 0;
    this.waiting = new Map();
    createInterface({ input: child.stdout }).on("line", (line) => {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      const w = this.waiting.get(msg.id);
      if (!w) return;
      this.waiting.delete(msg.id);
      if (msg.ok) w.resolve(msg);
      else w.reject(new Error(msg.error));
    });
    child.on("exit", () => {
      for (const w of this.waiting.values()) w.reject(new Error("the proxy stopped"));
      this.waiting.clear();
    });
  }

  ask(op, args = {}) {
    const id = ++this.n;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.child.stdin.write(JSON.stringify({ id, op, ...args }) + "\n");
    });
  }

  /** A listener named `name` forwarding to `target` (`host:port`); its port. */
  async listen(name, target) {
    return (await this.ask("listen", { name, target })).port;
  }

  profile(name, profile) {
    return this.ask("profile", { name, ...profile });
  }

  async stats(name, reset = false) {
    const s = await this.ask("stats", { name, reset });
    return { up: s.up, down: s.down, upChunks: s.upChunks, downChunks: s.downChunks, conns: s.conns, open: s.open };
  }

  async stop() {
    if (this.child.exitCode !== null) return;
    const ended = new Promise((r) => this.child.once("exit", r));
    this.ask("close").catch(() => {});
    const t = setTimeout(() => this.child.kill("SIGKILL"), 2000);
    await ended;
    clearTimeout(t);
  }
}
