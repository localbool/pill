// A headless Chrome over its own debugging protocol, no library: just what app-boot-bench.mjs asks of it.

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The longest a command may take: a page that crashed answers none, and none here waits for the page's own work. */
const COMMAND_MOST = 30_000;

export class Chrome {
  static async start(bin, flags = []) {
    const profile = mkdtempSync(join(tmpdir(), "pill-boot-chrome-"));
    const args = ["--headless", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--no-first-run", "--disable-background-networking", "--disable-component-update", "--disable-sync", "--mute-audio", "--window-size=1440,900", "--remote-debugging-port=0", `--user-data-dir=${profile}`, ...flags, "about:blank"];
    const child = spawn(bin, args, { stdio: ["ignore", "ignore", "pipe"] });
    let log = "";
    const url = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`Chrome did not start:\n${log.slice(-3000)}`));
      }, 60_000);
      child.on("error", reject);
      child.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Chrome ended (${code}):\n${log.slice(-3000)}`));
      });
      child.stderr.on("data", (d) => {
        log = (log + d).slice(-50_000);
        const found = /DevTools listening on (ws:\/\/\S+)/.exec(log);
        if (!found) return;
        clearTimeout(timer);
        resolve(found[1]);
      });
    });
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = () => reject(new Error("Chrome's debugging socket did not open"));
    });
    return new Chrome(child, profile, ws);
  }

  constructor(child, profile, ws, commandMost = COMMAND_MOST) {
    this.commandMost = commandMost;
    this.child = child;
    this.profile = profile;
    this.ws = ws;
    this.n = 0;
    this.waiting = new Map();
    this.listeners = new Set();
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id) {
        const w = this.waiting.get(m.id);
        if (m.error) w?.reject(new Error(`${w.method}: ${m.error.message}`));
        else w?.resolve(m.result);
      } else for (const listen of this.listeners) listen(m.method, m.params, m.sessionId);
    };
    ws.onclose = () => {
      for (const w of this.waiting.values()) w.reject(new Error(`${w.method}: Chrome is gone`));
    };
  }

  /** A command's result. Rejected when Chrome is gone, refuses it, or has not answered in `commandMost` ms. */
  send(method, params = {}, sessionId) {
    const id = ++this.n;
    return new Promise((resolve, reject) => {
      if (this.ws.readyState !== WebSocket.OPEN) throw new Error(`${method}: Chrome is gone`);
      const settle = (f) => (v) => {
        clearTimeout(timer);
        this.waiting.delete(id);
        f(v);
      };
      const w = { method, resolve: settle(resolve), reject: settle(reject) };
      const timer = setTimeout(() => w.reject(new Error(`${method}: no answer in ${this.commandMost} ms (a page that crashed?)`)), this.commandMost);
      this.waiting.set(id, w);
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  /** `fn(method, params, sessionId)` for every event, until the returned function is called. */
  on(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  async stop() {
    if (this.child.exitCode === null && this.child.signalCode === null) {
      const gone = new Promise((resolve) => this.child.once("exit", resolve));
      this.child.kill("SIGKILL");
      await gone;
    }
    rmSync(this.profile, { recursive: true, force: true, maxRetries: 5 });
  }
}
