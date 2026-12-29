#!/usr/bin/env node
// What pill.link costs the app, end to end: the real pill-hub, a real relay and the app's own client (@pill/sync, its
// tunnel, its pacer, its file transfers), as they are built. README.md says how to run it and what the numbers mean.
//
//   node bench/pill-link/e2e-bench.mjs --pill-link=<pill-link checkout, cf/ npm ci'd> [--relays=cf,rust]
//        [--rtts=0,80,250] [--only=connect,interactive,bulk,wire,streams] [--quick] [--rounds=3] [--out=<folder>] [--run-id=<name>]
//   node bench/pill-link/e2e-bench.mjs --compare <before.json>[,<again.json>] <after.json>[,<again.json>]

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { downloadPieces, upload } from "../../scripts/bench-file-transfer/lib/client.mjs";
import { MiB, payload } from "../../scripts/bench-file-transfer/lib/payload.mjs";
import { combine, compareFiles, markdown, metric } from "./lib/report.mjs";
import { mbps, round, summary } from "./lib/stats.mjs";
import { PILL, World, capture, dials, prose, quiet, resetPeak, usage } from "./lib/world.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const BULK = 10 * MiB;
const SCENARIOS = ["connect", "interactive", "bulk", "wire", "streams"];
const FULL = { rounds: 3, seed: 400, cold: 5, reconnects: 10, asks: 300, askEveryMs: 20, bulkRuns: 5, wireRuns: 8, codecRuns: 300, streams: 50 };
const QUICK = { rounds: 1, seed: 40, cold: 2, reconnects: 3, asks: 40, askEveryMs: 20, bulkRuns: 1, wireRuns: 2, codecRuns: 20, streams: 8 };
/** The payloads a command carries in the wire scenario, and what each costs at most to seal: a kind byte and a tag a frame. */
const PAYLOADS = [512, 8 * 1024, 64 * 1024];
const SEAL = 17;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (words) => console.error(`${new Date().toISOString().slice(11, 19)} ${words}`);

/** `count` of `ask`, one every `everyMs` whether or not the last was answered: each one's ms. */
async function askEvery(ask, count, everyMs) {
  const out = [];
  const t0 = performance.now();
  for (let i = 0; i < count; i++) {
    const wait = t0 + i * everyMs - performance.now();
    if (wait > 0) await sleep(wait);
    const at = performance.now();
    out.push(ask(i).then(() => performance.now() - at));
  }
  return Promise.all(out);
}

async function connect(world, k) {
  // The first loads what every later one finds loaded.
  await world.shut(await world.open());
  const cold = [];
  for (let i = 0; i < k.cold; i++) {
    const local = await world.open();
    cold.push(local.phases);
    await world.shut(local);
  }
  const local = await world.open();
  const reconnect = [];
  for (let i = 0; i < k.reconnects; i++) reconnect.push(await world.reconnect(local));
  const of = (name, runs) => Object.keys(runs[0]).map((phase) => metric(`${name}.${phase}`, "ms", "lower", summary(runs.map((r) => r[phase]))));
  return [...of("connect", cold), ...of("reconnect", reconnect)];
}

/** Transfers on `local`, one after another, until `stop()`: each one's ms. */
function keepMoving(world, local, direction, file) {
  let stopped = false;
  const done = (async () => {
    const runs = [];
    for (let i = 0; !stopped; i++) runs.push(await moveOnce(world, local, direction, file, i));
    return runs;
  })();
  done.catch(() => {});
  return {
    stop() {
      stopped = true;
      return done;
    },
  };
}

const uploads = new Map();
/** One transfer of `BULK` bytes as the app makes it: its ms. The bytes are made before the clock starts, once each. */
async function moveOnce(world, local, direction, file, i) {
  const relay = world.relay !== "direct";
  if (direction === "download") return (await downloadPieces(world.client, local, file, { relay })).wallMs;
  const seed = `up-${i % 8}`;
  if (!uploads.has(seed)) uploads.set(seed, payload(BULK, seed));
  return (await upload(world.client, local, uploads.get(seed), `${seed}.bin`, { relay })).wallMs;
}

async function interactive(world, k) {
  const file = await world.keep(payload(BULK, "down"), "down.bin");
  const local = await world.open();
  const pill = local.pill;
  const filed = await pill.send("item.file", { project: world.project, title: "Asked over and over", auto_dispatch: false, closes_on: { kind: "manual" } }).answer;
  const item = filed.output?.item;
  if (!item) throw new Error(`item.file: ${JSON.stringify(filed).slice(0, 500)}`);
  const kinds = {
    read: () => pill.read("places.list", {}),
    command: async (i) => {
      const said = await pill.send("item.set_scope", { item, lanes: [`asked-${i}`] }).answer;
      if (said.ok === false) throw new Error(`item.set_scope: ${JSON.stringify(said).slice(0, 500)}`);
    },
  };
  // The windows grow and the code warms before anything is timed.
  for (const direction of ["download", "upload"]) await moveOnce(world, local, direction, file, 0);
  const out = [];
  for (const [kind, ask] of Object.entries(kinds)) {
    const idle = summary(await askEvery(ask, k.asks, k.askEveryMs));
    out.push(metric(`${kind}.idle`, "ms", "lower", idle));
    for (const direction of ["download", "upload"]) {
      const moving = keepMoving(world, local, direction, file);
      await sleep(200);
      const busy = summary(await askEvery(ask, k.asks, k.askEveryMs));
      const runs = await moving.stop();
      out.push(metric(`${kind}.under_${direction}`, "ms", "lower", busy, { load_MBps: round(mbps(runs.length * BULK, runs.reduce((a, b) => a + b, 0))), p99_over_idle: round(busy.p99 / idle.p99) }));
    }
  }
  return out;
}

async function bulk(world, k) {
  const file = await world.keep(payload(BULK, "down"), "down.bin");
  const local = await world.open();
  const out = [];
  for (const direction of ["download", "upload"]) {
    await moveOnce(world, local, direction, file, 0);
    const before = usage(world.hub.child.pid);
    const runs = [];
    for (let i = 1; i <= k.bulkRuns; i++) runs.push(await moveOnce(world, local, direction, file, i));
    const cpuMs = usage(world.hub.child.pid).cpuMs - before.cpuMs;
    const extra = { hub_cpu_ms_per_mib: round(cpuMs / ((k.bulkRuns * BULK) / MiB)), fragment: local.pill.status.relayFragment ?? 0 };
    out.push(metric(`bulk.${direction}`, "MB/s", "higher", summary(runs.map((ms) => mbps(BULK, ms))), extra));
  }
  return out;
}

/** What `fn` takes, `runs` times over: µs each. */
function timed(fn, runs) {
  for (let i = 0; i < Math.min(50, runs); i++) fn();
  return Array.from({ length: runs }, () => {
    const t0 = performance.now();
    fn();
    return (performance.now() - t0) * 1000;
  });
}

async function wire(world, k) {
  const { encode, decodeSync } = world.client.wire;
  const out = [];
  const local = await world.open();
  const dial = dials.at(-1);
  const fragment = local.pill.status.relayFragment ?? 16 * 1024;
  for (const size of PAYLOADS) {
    const args = (i) => ({ project: world.project, slug: `wire/${size}`, title: "Wire", body: prose(size, i), expected_version: i, change_summary: "Wire" });
    const plain = encode({ t: "cmd", id: "01MB0X8V0M4XN73CTF13R4RMMM", name: "wiki.write", args: args(1) }).length;
    // What left this device for each command, less its seals (a ping of the line's own now and then with it: the median says).
    const sent = [];
    for (let i = 0; i < k.wireRuns; i++) {
      const before = { bytes: dial.sentBytes, frames: dial.sent };
      const said = await local.pill.send("wiki.write", args(i)).answer;
      if (said.ok === false) throw new Error(`wiki.write: ${JSON.stringify(said).slice(0, 500)}`);
      const frames = dial.sent - before.frames;
      sent.push((dial.sentBytes - before.bytes - frames * SEAL) / encode({ t: "cmd", id: "01MB0X8V0M4XN73CTF13R4RMMM", name: "wiki.write", args: args(i) }).length);
    }
    out.push(metric(`wire.up.${size}.ratio`, "wire/plain", "lower", summary(sent, 3), { plain_bytes: plain, fragment }));
    const frame = { t: "cmd", id: "01MB0X8V0M4XN73CTF13R4RMMM", name: "wiki.write", args: args(1) };
    out.push(metric(`wire.up.${size}.encode`, "µs", "lower", summary(timed(() => encode(frame), k.codecRuns), 1)));
  }
  // What a new device's first catch-up is on the line, as the hub packed it: taken off a plain line, where it is bare.
  capture.keep = true;
  const plainLine = await world.open({ kind: "direct", url: world.hub.feedUrl });
  capture.keep = false;
  const messages = dials.at(-1).messages;
  await world.shut(plainLine);
  const binary = (plainLine.pill.status.features ?? []).includes("binary_bytes");
  const read = messages.map((m) => decodeSync(m, undefined, binary));
  const total = (key) => read.reduce((a, r) => a + r[key], 0);
  out.push(metric("wire.down.catch_up.ratio", "wire/plain", "lower", { n: messages.length, p50: round(total("wire") / total("json"), 3) }, { wire_bytes: total("wire"), plain_bytes: total("json") }));
  out.push(metric("wire.down.catch_up.decode", "ms", "lower", summary(timed(() => messages.forEach((m) => decodeSync(m, undefined, binary)), Math.ceil(k.codecRuns / 10)).map((us) => us / 1000), 2)));
  return out;
}

/** What `k.streams` devices at once cost the hub: open and quiet, all reading a file, and once they are gone. */
async function streams(world, k) {
  const pid = world.hub.child.pid;
  const file = await world.keep(payload(MiB, "one"), "one.bin");
  // The first line warms the hub's code and pools; it stays, so no count starts from none.
  await world.open();
  await quiet(pid);
  const before = usage(pid);
  const locals = [];
  const t0 = performance.now();
  for (let i = 0; i < k.streams; i++) locals.push(await world.open());
  const openMs = performance.now() - t0;
  await quiet(pid);
  const open = usage(pid);
  resetPeak(pid);
  const t1 = performance.now();
  await Promise.all(locals.map((l) => downloadPieces(world.client, l, file, { relay: world.relay !== "direct" })));
  const readMs = performance.now() - t1;
  const busy = usage(pid);
  for (const l of locals) await world.shut(l);
  await quiet(pid);
  const after = usage(pid);
  const each = (n) => round((n * 1024) / k.streams, 0);
  const one = (id, unit, better, value, extra) => metric(id, unit, better, { n: k.streams, p50: value }, extra);
  return [
    one("streams.open.hub_memory_each", "KiB", "lower", each(open.rssMib - before.rssMib), { hub_mib_before: round(before.rssMib, 1), hub_mib_open: round(open.rssMib, 1) }),
    one("streams.open.hub_cpu_each", "ms", "lower", round((open.cpuMs - before.cpuMs) / k.streams), { wall_ms_each: round(openMs / k.streams, 1) }),
    one("streams.reading.hub_peak_each", "KiB", "lower", each(busy.peakMib - before.rssMib), { hub_mib_peak: round(busy.peakMib, 1) }),
    one("streams.reading.MBps", "MB/s", "higher", round(mbps(k.streams * MiB, readMs)), { hub_cpu_ms_per_mib: round((busy.cpuMs - open.cpuMs) / k.streams) }),
    one("streams.closed.hub_memory_left", "MiB", "lower", round(after.rssMib - before.rssMib, 1)),
  ];
}

const RUN = { connect, interactive, bulk, wire, streams };

/** What a scenario is measured over: distance where it tells, and no relay beside one where the relay's own cost does. */
function cells(only, relays, rtts) {
  const out = [];
  for (const scenario of only) {
    const near = scenario === "wire" || scenario === "streams";
    for (const rttMs of near ? [0] : rtts) for (const relay of scenario === "wire" ? relays.slice(0, 1) : relays) out.push({ scenario, relay, rttMs });
    if (scenario !== "wire") out.push({ scenario, relay: "direct", rttMs: 0 });
  }
  return out;
}

const list = (words) => words.split(",").filter(Boolean);
const git = (dir) => {
  try {
    return execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    return null;
  }
};

async function main() {
  const { values: a, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      "pill-link": { type: "string" },
      relays: { type: "string", default: "cf,rust" },
      rtts: { type: "string", default: "0,80,250" },
      only: { type: "string", default: SCENARIOS.join(",") },
      quick: { type: "boolean", default: false },
      rounds: { type: "string" },
      out: { type: "string", default: join(HERE, "results") },
      "run-id": { type: "string" },
      compare: { type: "boolean", default: false },
    },
  });
  if (a.compare) {
    console.log(compareFiles(positionals));
    return;
  }
  const relays = list(a.relays);
  const rtts = list(a.rtts).map(Number);
  const only = list(a.only);
  if (relays.some((r) => r !== "cf" && r !== "rust")) throw new Error(`--relays takes cf and rust: ${a.relays}`);
  if (rtts.some((n) => !(n >= 0))) throw new Error(`--rtts takes numbers of 0 or more: ${a.rtts}`);
  if (only.some((s) => !SCENARIOS.includes(s))) throw new Error(`--only takes ${SCENARIOS.join(", ")}: ${a.only}`);
  const cf = a["pill-link"] ? resolve(a["pill-link"], "cf") : null;
  const bins = { hub: join(PILL, "target/release/pill-hub"), relay: join(PILL, "target/release/pill-link"), cf };
  if (!existsSync(bins.hub)) throw new Error(`no pill-hub at ${bins.hub}: run.sh builds everything first`);
  if (relays.includes("rust") && !existsSync(bins.relay)) throw new Error(`no pill-link at ${bins.relay}: run.sh builds everything first`);
  if (relays.includes("cf") && !(cf && existsSync(join(cf, "node_modules/wrangler")))) throw new Error("the cf relay needs --pill-link=<a pill-link checkout> with `npm ci` done in its cf/");

  const k = { ...(a.quick ? QUICK : FULL) };
  if (a.rounds) k.rounds = Number(a.rounds);
  if (!(Number.isInteger(k.rounds) && k.rounds >= 1)) throw new Error("--rounds takes a whole number of 1 or more");
  const started = new Date();
  const report = {
    schema: "bench@1",
    suite: "pill-link-e2e",
    title: "pill.link end-to-end benchmark",
    commit: process.env.BENCH_COMMIT || git(PILL),
    pill_link_commit: process.env.BENCH_PILL_LINK_COMMIT || (cf ? git(cf) : null),
    started: started.toISOString(),
    scale: a.quick ? "quick" : "full",
    host: { cpu: os.cpus()[0]?.model, cpus: os.cpus().length, memory_gib: round(os.totalmem() / 2 ** 30, 1), kernel: os.release(), node: process.version },
    network: { rtt_ms: "device to hub and back, half on each leg", handshake_rtts: 2 },
    rounds: k.rounds,
    settings: k,
    cells: [],
  };
  const all = cells(only, relays, rtts).map((cell) => ({ ...cell, rounds: [] }));
  for (let i = 1; i <= k.rounds; i++) {
    for (const { scenario, relay, rttMs, rounds } of all) {
      say(`round ${i} of ${k.rounds}: ${scenario} ${relay} ${rttMs} ms`);
      const world = await World.start({ relay, rttMs, seed: k.seed, bins });
      try {
        rounds.push(await RUN[scenario](world, k));
      } catch (e) {
        console.error(world.logs());
        throw e;
      } finally {
        await world.stop();
      }
    }
  }
  report.cells = all.map(({ scenario, relay, rttMs, rounds }) => ({ relay, rtt_ms: rttMs, scenario, metrics: combine(rounds) }));
  report.took_s = round((Date.now() - started) / 1000, 0);
  mkdirSync(a.out, { recursive: true });
  const base = join(a.out, a["run-id"] ?? `${started.toISOString().slice(0, 10)}-e2e-${(report.commit ?? "unknown").slice(0, 7)}`);
  writeFileSync(`${base}.json`, `${JSON.stringify(report, null, 1)}\n`);
  writeFileSync(`${base}.md`, markdown(report));
  console.log(markdown(report));
  say(`wrote ${base}.json and .md`);
  // The engine keeps timers of its own.
  process.exit(0);
}

await main();
