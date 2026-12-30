// What a scenario measures: a throwaway pill-hub, a relay (or none), the distance between, and the app's own client
// (@pill/sync and the app's file transfers, compiled) on this side of it. The hub and the client are run as
// scripts/bench-file-transfer runs them.

import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

import { SYNC_DIST, connect, loadClient, upload } from "../../../scripts/bench-file-transfer/lib/client.mjs";
import { EphemeralHub } from "../../../scripts/bench-file-transfer/lib/hub.mjs";

const LIB = fileURLToPath(new URL(".", import.meta.url));
export const PILL = resolve(LIB, "../../..");
export const PROSE = readFileSync(join(LIB, "../fixtures/prose.md"), "utf8");
const START_MOST = 120_000;

/** `n` characters of real prose, code and tables, from a place of `seed`'s own. */
export function prose(n, seed = 0) {
  const at = (seed * 977) % (PROSE.length - 1);
  return (PROSE.slice(at) + PROSE.repeat(Math.ceil(n / PROSE.length))).slice(0, n);
}

/** The `n`th address of the benchmarking range (RFC 2544): each line a device of its own to the relay. */
export const benchIp = (n) => `198.${18 + ((n >> 16) & 1)}.${(n >> 8) & 255}.${n & 255}`;

/**
 * Every WebSocket dialled, in order: when (`at`), when it opened, when each of its first messages came (`heard`), and
 * the bytes and messages it sent. `keep`: the messages themselves, from now on.
 */
export const dials = [];
export const capture = { keep: false };

let client = null;
/** The compiled client, with every dial and every welcome and catch-up timed. */
export async function bench() {
  if (client) return client;
  client = await loadClient();
  const Base = globalThis.WebSocket;
  globalThis.WebSocket = class extends Base {
    constructor(url) {
      const dial = { url: String(url), at: performance.now(), open: 0, heard: [], sent: 0, sentBytes: 0, messages: [] };
      super(url, { headers: { "x-bench-ip": benchIp(dials.length + 1) } });
      this.dial = dial;
      dials.push(dial);
      this.addEventListener("open", () => (dial.open = performance.now()));
      this.addEventListener("message", (e) => {
        if (dial.heard.length < 8) dial.heard.push(performance.now());
        if (capture.keep) dial.messages.push(new Uint8Array(e.data));
      });
    }
    send(data) {
      this.dial.sent++;
      this.dial.sentBytes += data.byteLength ?? data.length;
      super.send(data);
    }
  };
  const at = (file) => import(pathToFileURL(resolve(SYNC_DIST, file)).href);
  const [{ Engine }, wire] = await Promise.all([at("engine.js"), at("wire.js")]);
  const frame = Engine.prototype.frame;
  if (typeof frame !== "function") throw new Error("the engine reads its frames elsewhere now (Engine.frame): point lib/world.mjs at it");
  Engine.prototype.frame = function (said, size) {
    if (said.t === "welcome") this.benchWelcome = performance.now();
    const out = frame.call(this, said, size);
    if (said.t === "caught_up" && !said.part) {
      this.benchCaughtUp = performance.now();
      this.benchOnCaughtUp?.();
    }
    return out;
  };
  client.wire = wire;
  return client;
}

/** A child process, ended by `stop()`. The self-hosted relay and pill-hub do not end with this one: only `stop()` ends them. */
class Child {
  constructor(name, command, args, env = {}) {
    this.name = name;
    this.log = "";
    this.child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] });
    this.child.stderr.on("data", (d) => (this.log = (this.log + d).slice(-20_000)));
    this.child.on("error", (e) => (this.log += e));
    this.exited = new Promise((done) => this.child.on("close", done));
    this.first = new Promise((done, reject) => {
      const timer = setTimeout(() => reject(new Error(`${name} did not start in time:\n${this.log}`)), START_MOST);
      createInterface({ input: this.child.stdout }).on("line", (line) => {
        clearTimeout(timer);
        done(line);
      });
      this.exited.then(() => {
        clearTimeout(timer);
        reject(new Error(`${name} ended:\n${this.log}`));
      });
    });
    this.first.catch(() => {});
  }
  async stop() {
    this.child.stdin.end();
    this.child.kill("SIGTERM");
    const timer = setTimeout(() => this.child.kill("SIGKILL"), 5_000);
    await this.exited;
    clearTimeout(timer);
  }
}

export function freePort() {
  return new Promise((done, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => done(port));
    });
  });
}

export async function until(test, what, ms = 60_000) {
  const end = Date.now() + ms;
  while (!(await test())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

const many = "1000000/1000000";
const RUST_ENV = {
  PILL_LINK_CLIENT_IP_HEADER: "x-bench-ip",
  PILL_LINK_RATE_TUNNEL: many,
  PILL_LINK_RATE_STREAM_OPEN: many,
  PILL_LINK_RATE_STATUS: many,
  RUST_LOG: "warn",
};

export class World {
  /**
   * `relay`: `cf` (a pill-link checkout's Worker and Durable Object, in workerd), `rust` (the vendored pill-link-server)
   * or `direct` (none: the hub's plain feed). `rttMs`: device to hub and back, half of it on each leg; 0 leaves the
   * proxy out. `handshakeRtts`: what a dial takes before its first byte (a TCP connect and TLS 1.3: 2). `seed`: tasks
   * and wiki pages the workspace holds.
   */
  static async start(opts) {
    const world = new World();
    try {
      await world.up(opts);
      return world;
    } catch (e) {
      const logs = world.logs();
      await world.stop();
      throw new Error(`${e.message}\n${logs}`, { cause: e });
    }
  }

  children = [];
  locals = new Set();
  work = mkdtempSync(join(tmpdir(), "pill-e2e-bench-"));

  run(name, command, args, env) {
    const child = new Child(name, command, args, env);
    this.children.unshift(child);
    return child;
  }

  async up(opts) {
    await this.lay(opts);
    await quiet(this.hub.child.pid);
  }

  async lay({ relay, rttMs = 0, handshakeRtts = 2, seed = 0, bins }) {
    this.client = await bench();
    this.relay = relay;
    this.hub = await EphemeralHub.start(bins.hub);
    this.seedLine = await this.open({ kind: "direct", url: this.hub.feedUrl });
    this.e2eKey = this.seedLine.engine.e2eKey;
    await this.seed(seed);
    const port = relay === "direct" ? Number(this.hub.clientsAddr.split(":")[1]) : await freePort();
    let legs = { device: port, hub: port };
    if (rttMs > 0) {
      const leg = (name) => ({ name, target: `127.0.0.1:${port}`, rttMs: relay === "direct" ? rttMs : rttMs / 2, handshakeRtts });
      legs = await this.distance([leg("device"), leg("hub")]);
    }
    if (relay === "direct") {
      this.way = { kind: "direct", url: `ws://127.0.0.1:${legs.device}/` };
      return;
    }
    const publicUrl = `http://127.0.0.1:${legs.hub}`;
    const status = `http://127.0.0.1:${port}/v1/hub/${await this.client.tunnel.hubIdFromKey(this.e2eKey)}/status`;
    if (relay === "cf") {
      const host = { cfDir: bins.cf, port, publicUrl, work: this.work };
      await this.run("workerd", process.execPath, [join(LIB, "workerd-host.mjs"), JSON.stringify(host)]).first;
    } else {
      this.run("pill-link", bins.relay, [], { ...RUST_ENV, PILL_LINK_LISTEN: `127.0.0.1:${port}`, PILL_LINK_PUBLIC_URL: publicUrl });
      await until(() => fetch(`http://127.0.0.1:${port}/healthz`).then((r) => r.ok, () => false), "the Rust relay");
    }
    this.hub.relay(publicUrl);
    let asked = 0;
    await until(async () => (await fetch(status, { headers: { "x-bench-ip": benchIp(100_000 + ++asked) } }).then((r) => r.json(), () => ({}))).online === true, "the hub on the relay");
    this.relayPort = port;
    this.way = { kind: "relay", relayUrl: `http://127.0.0.1:${legs.device}`, hubKey: this.e2eKey };
  }

  /** The port each of `legs` (`proxy.mjs`) is reached at, by its name. */
  async distance(legs) {
    return JSON.parse(await this.run("the proxy", process.execPath, [join(LIB, "proxy.mjs"), JSON.stringify(legs)]).first);
  }

  /** A project with `n` tasks and a tenth as many wiki pages, their words real prose: what a catch-up brings. */
  async seed(n) {
    const must = async (name, args) => {
      const said = await this.seedLine.pill.send(name, args).answer;
      if (said.ok === false) throw new Error(`${name}: ${JSON.stringify(said).slice(0, 500)}`);
      return said;
    };
    this.hub.cmd("project.create", { name: "Relay launch" });
    const find = () => this.hub.cli(["get", "rows", JSON.stringify({ kind: "project" })]).result.map((r) => r.row).find((p) => p.name === "Relay launch")?.id;
    this.project = find();
    if (!this.project) throw new Error("the hub made no project");
    const file = (i) => must("item.file", { project: this.project, title: `Task ${i}: ${prose(60, i).replace(/\s+/g, " ")}`, body: prose(600, i), auto_dispatch: false, closes_on: { kind: "manual" } });
    const page = (i) => must("wiki.write", { project: this.project, slug: `notes/page-${i}`, title: `Page ${i}`, summary: "Bench page", body: prose(4_000, i), expected_version: 0, change_summary: "New doc" });
    for (let i = 0; i < n; i += 20) await Promise.all(Array.from({ length: Math.min(20, n - i) }, (_, j) => file(i + j)));
    for (let i = 0; i < n / 10; i++) await page(i);
  }

  /** A new device's engine, open and caught up; `phases` say how long each step of its dial took. */
  async open(way = this.way) {
    const { token } = this.hub.device(`bench ${++this.devices}`);
    const from = dials.length;
    const local = await connect(this.client, way, token);
    this.locals.add(local);
    local.phases = phases(dials[from], local.engine);
    return local;
  }
  devices = 0;

  /** Drops `local`'s line and lets it dial again: the phases of the new one. */
  async reconnect(local) {
    const from = dials.length;
    const caught = new Promise((done, reject) => {
      const timer = setTimeout(() => reject(new Error("the line did not come back")), 30_000);
      local.engine.benchOnCaughtUp = () => {
        clearTimeout(timer);
        done();
      };
    });
    local.engine.line.restart("bench");
    await caught;
    local.engine.benchOnCaughtUp = undefined;
    return phases(dials[from], local.engine);
  }

  async shut(local) {
    this.locals.delete(local);
    await local.close();
  }

  /** A file kept on the hub to read back: its id. */
  async keep(bytes, name) {
    return (await upload(this.client, this.seedLine, bytes, name)).kept.id;
  }

  logs() {
    return [...this.children.map((c) => `--- ${c.name}\n${c.log.slice(-3_000)}`), `--- pill-hub\n${this.hub?.logTail?.() ?? ""}`].join("\n");
  }

  async stop() {
    for (const local of [...this.locals]) await this.shut(local).catch(() => {});
    await this.hub?.stop();
    for (const c of this.children) await c.stop();
    rmSync(this.work, { recursive: true, force: true });
  }
}

/** A dial's steps, in ms: through a relay the hub's first message is its handshake reply, and then its welcome. */
function phases(dial, engine) {
  const handshake = /\/v1\/tunnel\//.test(dial.url) ? dial.heard[0] : dial.open;
  return {
    ws_open: dial.open - dial.at,
    plk2_handshake: handshake - dial.open,
    hello_to_welcome: engine.benchWelcome - handshake,
    catch_up: engine.benchCaughtUp - engine.benchWelcome,
    total: engine.benchCaughtUp - dial.at,
  };
}

/** A process's memory now and at its highest since `resetPeak` (MiB), and the CPU it has used (ms). Linux. */
export function usage(pid) {
  const status = readFileSync(`/proc/${pid}/status`, "utf8");
  const kib = (key) => Number(new RegExp(`${key}:\\s+(\\d+) kB`).exec(status)[1]);
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  // utime and stime, in clock ticks of 10 ms.
  return { rssMib: kib("VmRSS") / 1024, peakMib: kib("VmHWM") / 1024, cpuMs: (Number(fields[11]) + Number(fields[12])) * 10 };
}

/**
 * Waits for a process to have used next to no CPU for two seconds in a row: a hub just started or seeded still has work
 * of its own to end, which would count against whatever is measured meanwhile. After `most` ms it is as quiet as it gets.
 */
export async function quiet(pid, most = 30_000) {
  const end = Date.now() + most;
  let still = 0;
  for (let last = usage(pid).cpuMs; still < 2 && Date.now() < end; ) {
    await new Promise((r) => setTimeout(r, 1_000));
    const now = usage(pid).cpuMs;
    still = now - last <= 30 ? still + 1 : 0;
    last = now;
  }
}

export function resetPeak(pid) {
  const path = `/proc/${pid}/clear_refs`;
  writeFileSync(path, "5");
}
