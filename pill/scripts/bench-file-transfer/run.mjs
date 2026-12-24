#!/usr/bin/env node
// Multi-transport file transfer benchmark: one throwaway pill-hub, the real client code, and an RTT/jitter proxy in
// front of each way to it. Writes results/<run-id>.json and results/<run-id>.md.
//
//   node run.mjs [--transports=lan,tailscale,pill-link] [--sizes=256k,2m,10m,50m]
//                [--directions=download,upload] [--runs=3] [--warmup=1] [--slow-cell-seconds=15]
//                [--no-idle-probe] [--idle-seconds=15]
//                [--max-seconds-per-cell=180] [--live-sizes=2m,10m] [--live-runs=2]
//                [--live-relay-url=<url> | --live-calibration] [--allow-prod-relay]
//                [--hub-bin=../../target/release/pill-hub] [--pill-link-cf=<pill-link checkout>/cf]
//                [--out=results] [--run-id=<id>] [--no-profile] [--keep-hub]
//
// Transports (aliases in brackets): lan · tailscale-local, tailscale-wan [tailscale] · pill-link-eu [pill-link-local],
// pill-link-dubai [pill-link-wan] ([pill-link] both) · pill-link-live-cal · r2-eu, r2-dubai [r2] (Rung 4: zero-knowledge
// ephemeral R2 offload through the same workerd, at the pill.link profiles: lib/r2.mjs).
//
// Live calibration (pill-link-live-cal) is off unless asked for: by naming it in --transports, by --live-calibration,
// or by --live-relay-url=<url> (the relay to calibrate against; https://pill.link when not given). It registers this
// run's throwaway hub on that relay, so a production pill.link target (pill.link or *.pill.link) also needs
// --allow-prod-relay: a benchmark's hub never lands in production's relay analytics by accident.

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { DEFAULT_ASSUMPTIONS, r2CostReport, relayCostReport } from "./cost_model.mjs";
import { BENCH, PILL, connect, downloadPieces, downloadStream, loadClient, resetWs, upload, ws } from "./lib/client.mjs";
import { CpuProbe } from "./lib/cpu.mjs";
import { EphemeralHub } from "./lib/hub.mjs";
import { parseSize, payload, sha256Hex, sizeLabel, verify } from "./lib/payload.mjs";
import { PROFILES, Proxy } from "./lib/proxyctl.mjs";
import { r2Transfer } from "./lib/r2.mjs";
import { markdown } from "./lib/report.mjs";
import { percentile, round, summary, throughput } from "./lib/stats.mjs";
import { Workerd, freePort } from "./lib/workerd.mjs";

const ALIASES = {
  tailscale: ["tailscale-local", "tailscale-wan"],
  "pill-link": ["pill-link-eu", "pill-link-dubai"],
  "pill-link-local": ["pill-link-eu"],
  "pill-link-wan": ["pill-link-dubai"],
  r2: ["r2-eu", "r2-dubai"],
};
const ALL = ["lan", "tailscale-local", "tailscale-wan", "pill-link-eu", "pill-link-dubai", "pill-link-live-cal", "r2-eu", "r2-dubai"];
/** Each R2 transport runs at the pill.link profile of the same place. */
const R2_PROFILE = { "r2-eu": "pill-link-eu", "r2-dubai": "pill-link-dubai" };

/** The production relay: live calibration against it needs `--allow-prod-relay`. */
export const PROD_RELAY = "https://pill.link";

/** Whether a relay URL is production pill.link (the apex or any subdomain of it). */
export function isProdRelay(url) {
  const host = new URL(url).hostname.toLowerCase().replace(/\.$/, "");
  return host === "pill.link" || host.endsWith(".pill.link");
}

/**
 * The live calibration a run asked for: the transports with `pill-link-live-cal` added or taken out, and the relay it
 * dials (null when off). Off unless asked for (the transport named, `--live-calibration` or `--live-relay-url=<url>`);
 * `--no-live-calibration` turns it off whatever else says. Production pill.link needs `--allow-prod-relay`.
 */
export function liveCalibration(a, transports) {
  const off = transports.filter((t) => t !== "pill-link-live-cal");
  if (a["live-calibration"] === false) return { transports: off, url: null };
  if (a["live-relay-url"] === true || a["live-relay-url"] === "") throw new Error("--live-relay-url needs a value: --live-relay-url=<url>");
  const asked = transports.includes("pill-link-live-cal") || a["live-calibration"] === true || a["live-relay-url"] !== undefined;
  if (!asked) return { transports: off, url: null };
  const raw = a["live-relay-url"] ?? PROD_RELAY;
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`--live-relay-url: not a URL: ${raw}`);
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error(`--live-relay-url: http(s) only, not ${raw}`);
  if (isProdRelay(u.href) && a["allow-prod-relay"] !== true) {
    throw new Error(
      `live calibration against production ${u.origin} registers this run's throwaway hub there (counted in its relay analytics): ` +
        "add --allow-prod-relay to mean it, or point --live-relay-url=<url> at a non-production relay",
    );
  }
  return { transports: ALL.filter((t) => t === "pill-link-live-cal" || off.includes(t)), url: u.origin };
}

/** `--key=value` / `--flag` / `--no-flag` into an object. */
export function parseArgs(argv) {
  const o = {};
  for (const a of argv) {
    const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
    if (!m) continue;
    if (m[2] !== undefined) o[m[1]] = m[2];
    else if (m[1].startsWith("no-")) o[m[1].slice(3)] = false;
    else o[m[1]] = true;
  }
  return o;
}

/** The transports named, aliases expanded, in the order of `ALL`, each once. */
export function expandTransports(list) {
  const want = new Set();
  for (const t of String(list).split(",").map((s) => s.trim()).filter(Boolean)) {
    for (const x of ALIASES[t] ?? [t]) {
      if (!ALL.includes(x)) throw new Error(`unknown transport ${t}`);
      want.add(x);
    }
  }
  return ALL.filter((t) => want.has(t));
}

/** Lone small reads in the idle probe, a second apart. */
const LONE_READS = 10;

const say = (...a) => console.error(`[bench ${new Date().toISOString().slice(11, 19)}]`, ...a);

async function until(test, ms, what) {
  const end = Date.now() + ms;
  for (;;) {
    if (await test()) return;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

function git(dir, ...args) {
  try {
    return execFileSync("git", ["-C", dir, ...args], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    return null;
  }
}

/** RTT samples to an https URL over one kept-alive connection (the first, which pays the handshakes, dropped). */
async function rttSamples(url, n) {
  const xs = [];
  for (let k = 0; k <= n; k++) {
    const t0 = performance.now();
    const r = await fetch(url, { cache: "no-store" });
    await r.arrayBuffer();
    if (k > 0) xs.push(performance.now() - t0);
  }
  return xs;
}

/** TCP connect times to host:port (one RTT each: SYN, SYN-ACK). */
async function connectSamples(host, n, port = 443) {
  const xs = [];
  for (let k = 0; k < n; k++) {
    const t0 = performance.now();
    await new Promise((res, rej) => {
      const s = net.connect(port, host, () => {
        xs.push(performance.now() - t0);
        s.destroy();
        res();
      });
      s.once("error", rej);
      s.setTimeout(10_000, () => {
        s.destroy();
        rej(new Error("connect timeout"));
      });
    });
  }
  return xs;
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  const { transports, url: liveRelayUrl } = liveCalibration(a, expandTransports(a.transports ?? "lan,tailscale,pill-link"));
  const sizes = String(a.sizes ?? "256k,2m,10m,50m").split(",").map(parseSize);
  const directions = String(a.directions ?? "download,upload").split(",").map((s) => s.trim());
  const runs = Number(a.runs ?? 3);
  const warmup = Number(a.warmup ?? 1);
  const slowS = Number(a["slow-cell-seconds"] ?? 15);
  const capMs = Number(a["max-seconds-per-cell"] ?? 180) * 1000;
  // The idle probe on the first relay way (`--no-idle-probe` skips it): a quiet window of `--idle-seconds`, then
  // LONE_READS small reads a second apart.
  const idleProbe = a["idle-probe"] !== false;
  const idleS = Number(a["idle-seconds"] ?? 15);
  const liveSizes = String(a["live-sizes"] ?? "2m,10m").split(",").map(parseSize);
  const liveRuns = Number(a["live-runs"] ?? 2);
  const hubBin = resolve(a["hub-bin"] ?? resolve(PILL, "target/release/pill-hub"));
  const cfDir = a["pill-link-cf"] ? resolve(a["pill-link-cf"]) : process.env.PILL_LINK_CF ?? null;
  const profileCpu = a.profile !== false;
  const runId = a["run-id"] ?? `${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}`;
  const outDir = resolve(BENCH, a.out ?? "results");
  mkdirSync(outDir, { recursive: true });

  const started = Date.now();
  const res = {
    run_id: runId,
    started_at: new Date(started).toISOString(),
    args: { transports, sizes, directions, runs, warmup, slow_cell_seconds: slowS, max_seconds_per_cell: capMs / 1000, live_sizes: liveSizes, live_runs: liveRuns, live_relay_url: liveRelayUrl, profile_cpu: profileCpu },
    env: {
      node: process.version,
      cpus: os.cpus().length,
      cpu_model: os.cpus()[0]?.model,
      mem_gib: round(os.totalmem() / 1024 ** 3, 1),
      host: `${os.platform()} ${os.release()}`,
      pill_commit: process.env.BENCH_PILL_COMMIT ?? git(PILL, "rev-parse", "--short=10", "HEAD"),
      pill_link_commit: process.env.BENCH_PILL_LINK_COMMIT ?? (cfDir ? git(cfDir, "rev-parse", "--short=7", "HEAD") : null),
    },
    profiles: PROFILES,
    cost_assumptions: DEFAULT_ASSUMPTIONS,
    cells: [],
    calibration: null,
    bottlenecks: [],
  };

  const client = await loadClient();
  const cpu = profileCpu ? new CpuProbe(500) : null;
  say(`hub ${hubBin}`);
  const hub = await EphemeralHub.start(hubBin, { keep: !!a["keep-hub"] });
  const proxy = await Proxy.start();
  let workerd = null;
  const opened = [];
  const cleanup = async () => {
    for (const l of opened.splice(0)) await l.close().catch(() => {});
    await proxy.stop().catch(() => {});
    if (workerd) await workerd.stop().catch(() => {});
    await hub.stop().catch(() => {});
    await cpu?.close().catch(() => {});
  };
  process.once("SIGINT", () => cleanup().then(() => process.exit(130)));
  process.once("SIGTERM", () => cleanup().then(() => process.exit(143)));

  try {
    // The seed line: straight to the hub, no proxy. It puts each download's file on the hub and reads back each
    // upload for its SHA-256, outside any measured time.
    const seed = await connect(client, { kind: "direct", url: hub.feedUrl }, hub.device("bench seed").token);
    opened.push(seed);
    const e2eKey = seed.engine.e2eKey;
    if (typeof e2eKey !== "string" || e2eKey.length !== 43) throw new Error(`the hub said no Ed25519 key: ${e2eKey}`);
    const hubId = await client.tunnel.hubIdFromKey(e2eKey);
    say(`hub up at ${hub.clientsAddr}, hub_id ${hubId}`);
    const files = new Map();
    const allSizes = [...new Set([...sizes, ...(transports.includes("pill-link-live-cal") ? liveSizes : [])])];
    for (const size of allSizes) {
      const bytes = payload(size, `download-${size}`);
      const up = await upload(client, seed, bytes, `download-${size}.bin`);
      files.set(size, { id: up.kept.id, sha256: sha256Hex(bytes), size });
    }
    say(`seeded ${allSizes.map(sizeLabel).join(", ")}`);

    /** One measured transfer on `local`; `ctx` says the way. */
    const once = async (ctx, local, direction, size, k) => {
      const { relay, stream, legs, relayHubId } = ctx;
      for (const leg of legs) await proxy.stats(leg, true);
      if (relayHubId && ctx.workerd) await ctx.workerd.reset(relayHubId);
      resetWs();
      if (ctx.r2) await ctx.workerd.blobReset();
      await cpu?.start();
      let r;
      let want;
      if (ctx.r2) {
        // Download: the hub's side seals and PUTs over the hub leg, the device GETs over its own; upload the other way.
        const bytes = payload(size, `r2-${direction}-${size}-${ctx.transport}-${k}`);
        want = { sha256: sha256Hex(bytes), size };
        const [from, to] = direction === "download" ? [ctx.hubBase, ctx.devBase] : [ctx.devBase, ctx.hubBase];
        r = await r2Transfer(bytes, { senderBase: from, receiverBase: to, signalMs: ctx.profile.rttMs, capMs });
      } else if (direction === "download") {
        const file = files.get(size);
        want = { sha256: file.sha256, size };
        r = stream ? await downloadStream(local, file.id, { capMs }) : await downloadPieces(client, local, file.id, { relay, capMs });
      } else {
        const bytes = payload(size, `upload-${size}-${ctx.transport}-${k}`);
        want = { sha256: sha256Hex(bytes), size };
        r = await upload(client, local, bytes, `upload-${size}.bin`, { relay, capMs, direct: stream });
      }
      const cpuSplit = await cpu?.stop();
      const clientWs = { ...ws };
      const wire = {};
      for (const leg of legs) wire[leg] = await proxy.stats(leg);
      const doMetrics = relayHubId && ctx.workerd ? await ctx.workerd.metricsWhenIdle(relayHubId) : null;
      // Integrity: a download's bytes as hashed on arrival; an upload's as the hub kept them, read back on the seed line.
      const blobMetrics = ctx.r2 ? await ctx.workerd.blobMetrics() : null;
      let got;
      if (r.capped) got = { sha256: null, size: r.bytes };
      else if (direction === "download" || ctx.r2) got = { sha256: r.sha256, size: r.size };
      else {
        const back = await downloadPieces(client, seed, r.kept.id);
        got = { sha256: back.sha256, size: back.size };
      }
      const integrity = r.capped ? { pass: null, capped: true } : verify(want, got);
      const dev = wire[legs[0]];
      const wireDir = dev ? (direction === "download" ? dev.down : dev.up) : direction === "download" ? clientWs.receivedBytes : clientWs.sentBytes;
      const run = {
        k,
        wall_ms: round(r.wallMs, 1),
        ttfb_ms: round(r.ttfbMs, 1),
        bytes: r.bytes,
        capped: r.capped,
        extrapolated_wall_ms: r.capped && r.bytes > 0 ? round((r.wallMs * size) / r.bytes, 0) : null,
        ...throughput(r.bytes, r.wallMs),
        integrity,
        wire,
        wire_bytes: wireDir,
        wire_amp: r.bytes > 0 ? wireDir / r.bytes : null,
        client_ws: clientWs,
        cpu: cpuSplit ?? null,
        do: doMetrics,
      };
      if (blobMetrics) {
        run.r2 = { ...blobMetrics, chunks: r.chunks, chunk_bytes: r.chunkBytes };
        run.cost = r2CostReport(blobMetrics, Math.max(1, r.bytes), { signals: r.chunks + 1 });
      }
      if (doMetrics) {
        run.cost = relayCostReport(
          // Billed as Cloudflare bills it: while the object could not hibernate (`do_billable_ms`), else its active span.
          { wsMessagesIn: doMetrics.ws_messages_in_hub + doMetrics.ws_messages_in_device, httpRequests: doMetrics.ws_upgrades, doActiveMs: doMetrics.do_billable_ms ?? doMetrics.do_active_wall_ms },
          Math.max(1, r.bytes),
        );
      }
      if (integrity.pass === false) say(`INTEGRITY FAIL ${ctx.transport} ${direction} ${sizeLabel(size)}: ${JSON.stringify(integrity)}`);
      return run;
    };

    /** Every size and direction on one way; `estimate` carries each direction's last throughput forward. */
    const cellsOn = async (ctx, local, cellSizes, { fixedRuns } = {}) => {
      const out = [];
      for (const direction of directions) {
        let lastMBps = null;
        for (const size of cellSizes) {
          const predictedS = lastMBps ? size / 1e6 / lastMBps : 0;
          const slow = fixedRuns === undefined && predictedS > slowS;
          const nRuns = fixedRuns ?? (slow ? 1 : runs);
          const nWarm = fixedRuns !== undefined || slow ? 0 : warmup;
          say(`${ctx.transport} ${direction} ${sizeLabel(size)}: ${nWarm} warmup + ${nRuns} run(s)${slow ? ` (predicted ${predictedS.toFixed(0)} s)` : ""}`);
          for (let w = 0; w < nWarm; w++) await once(ctx, local, direction, size, -1 - w);
          const rs = [];
          for (let k = 0; k < nRuns; k++) rs.push(await once(ctx, local, direction, size, k));
          const cell = { transport: ctx.transport, profile: ctx.profile, path: ctx.path[direction], direction, size, mode: slow ? "slow" : "full", predicted_s: round(predictedS, 1), runs: rs, summary: summarize(rs) };
          out.push(cell);
          res.cells.push(cell);
          lastMBps = cell.summary.MBps.median;
          say(`  → ${round(lastMBps, 3)} MB/s median, wall ${round(cell.summary.wall_ms.median, 0)} ms, sha ${rs.every((r) => r.integrity.pass !== false) ? "ok" : "FAIL"}`);
        }
      }
      return out;
    };

    // ---- LAN: the hub's /e2e, sealed end to end, through the proxy at ~1 ms.
    if (transports.includes("lan")) {
      const port = await proxy.listen("lan", hub.clientsAddr);
      await proxy.profile("lan", PROFILES.lan);
      const local = await connect(client, { kind: "e2e", url: `ws://127.0.0.1:${port}/e2e`, e2eKey }, hub.device("bench lan").token);
      opened.push(local);
      await cellsOn(
        { transport: "lan", profile: PROFILES.lan, legs: ["lan"], relay: false, stream: false, path: { download: "/e2e WS · attachment.file 4 MiB pieces, 3 ahead", upload: "/e2e WS · attachment.upload 4 MiB pieces, 3 ahead" } },
        local,
        sizes,
      );
      await local.close();
      opened.splice(opened.indexOf(local), 1);
    }

    // ---- Tailscale: a direct ws:// line (the tailnet's WireGuard is the seal); downloads by HTTP /files/stream.
    for (const t of ["tailscale-local", "tailscale-wan"].filter((t) => transports.includes(t))) {
      const port = await proxy.listen(t, hub.clientsAddr);
      await proxy.profile(t, PROFILES[t]);
      const local = await connect(client, { kind: "direct", url: `ws://127.0.0.1:${port}/` }, hub.device(`bench ${t}`).token);
      opened.push(local);
      if (local.engine.directHttpOrigin() !== `http://127.0.0.1:${port}`) throw new Error(`direct origin ${local.engine.directHttpOrigin()}`);
      await cellsOn(
        { transport: t, profile: PROFILES[t], legs: [t], relay: false, stream: true, path: { download: "HTTP GET /files/stream/<ticket>", upload: "HTTP PUT /files/upload/<ticket> (else WS pieces)" } },
        local,
        sizes,
      );
      await local.close();
      opened.splice(opened.indexOf(local), 1);
    }

    // ---- pill.link in workerd: the real HubRelay, the proxy on both legs (device ↔ relay, hub ↔ relay).
    const wantsRelay = transports.some((t) => t.startsWith("pill-link") || t.startsWith("r2-"));
    let relayLegs = null;
    if (wantsRelay) {
      if (!cfDir) throw new Error("pill.link transports need --pill-link-cf=<pill-link checkout>/cf (npm ci done) or PILL_LINK_CF");
      const wport = await freePort();
      const hubLeg = await proxy.listen("relay-hub", `127.0.0.1:${wport}`);
      const devLeg = await proxy.listen("relay-dev", `127.0.0.1:${wport}`);
      relayLegs = { hubLeg, devLeg, wport };
      say(`workerd on ${wport}; hub leg :${hubLeg}, device leg :${devLeg}`);
      workerd = await Workerd.start(cfDir, { port: wport, publicUrl: `http://127.0.0.1:${hubLeg}` });
    }
    const relayOn = async (profile) => {
      await proxy.profile("relay-hub", profile);
      await proxy.profile("relay-dev", profile);
      hub.relay(`http://127.0.0.1:${relayLegs.hubLeg}`);
      await until(() => workerd.online(hubId), 60_000, "the hub online on the workerd relay");
    };
    const relayCells = async (name, profile, cellSizes, opts) => {
      await relayOn(profile);
      const local = await connect(client, { kind: "relay", relayUrl: `http://127.0.0.1:${relayLegs.devLeg}`, hubKey: e2eKey }, hub.device(`bench ${name}`).token);
      opened.push(local);
      const cells = await cellsOn(
        {
          transport: name,
          profile,
          legs: ["relay-dev", "relay-hub"],
          relay: true,
          stream: false,
          workerd,
          relayHubId: hubId,
          path: { download: "workerd HubRelay · attachment.file 256 KiB pieces, 8 ahead", upload: "workerd HubRelay · attachment.upload 512 KiB pieces, 3 ahead" },
        },
        local,
        cellSizes,
        opts,
      );
      if (idleProbe && !res.idle) res.idle = await idleOn(name, local);
      await local.close();
      opened.splice(opened.indexOf(local), 1);
      return cells;
    };
    /**
     * What the hub's object costs between transfers, with this line open: a quiet window with nothing sent (it should
     * be hibernation-eligible: $0), then lone small reads a second apart (the chatter of an open app), each billed for
     * as long as the object stays up for it, a timer left pending included.
     */
    const idleOn = async (name, local) => {
      const pause = (ms) => new Promise((r) => setTimeout(r, ms));
      await workerd.metricsWhenIdle(hubId, 5000);
      await workerd.reset(hubId);
      await pause(idleS * 1000);
      const quiet = await workerd.metricsWhenIdle(hubId, 5000);
      await workerd.reset(hubId);
      for (let k = 0; k < LONE_READS; k++) {
        await local.pill.read("places.list", {});
        await pause(1000);
      }
      const lone = await workerd.metricsWhenIdle(hubId, 5000);
      const pick = (m) => ({
        ws_messages_in: m.ws_messages_in_hub + m.ws_messages_in_device,
        serializeAttachment_calls: m.serializeAttachment_calls,
        pump_ticks: m.pump_ticks,
        do_billable_ms: m.do_billable_ms ?? m.do_active_wall_ms,
        do_tail_ms: m.do_tail_ms ?? null,
        idle: m.idle,
      });
      const out = { transport: name, quiet_s: idleS, quiet: pick(quiet), lone_reads: LONE_READS, lone: pick(lone) };
      out.lone.billable_ms_per_read = out.lone.do_billable_ms / LONE_READS;
      say(`idle ${name}: quiet ${idleS} s billed ${out.quiet.do_billable_ms} ms; ${LONE_READS} lone reads billed ${out.lone.do_billable_ms} ms (${out.lone.billable_ms_per_read.toFixed(1)} ms each)`);
      return out;
    };
    for (const t of ["pill-link-eu", "pill-link-dubai"].filter((t) => transports.includes(t))) await relayCells(t, PROFILES[t], sizes);

    // ---- Rung 4: ephemeral R2 offload through the same workerd (its stateless blob route and local R2), the proxy on
    // both legs at the pill.link profile; the tunnel's part (the key, each chunk's arrival) modelled as one trip.
    for (const t of ["r2-eu", "r2-dubai"].filter((t) => transports.includes(t))) {
      const profile = PROFILES[R2_PROFILE[t]];
      await proxy.profile("relay-hub", profile);
      await proxy.profile("relay-dev", profile);
      await cellsOn(
        {
          transport: t,
          profile,
          legs: ["relay-dev", "relay-hub"],
          r2: true,
          workerd,
          hubBase: `http://127.0.0.1:${relayLegs.hubLeg}`,
          devBase: `http://127.0.0.1:${relayLegs.devLeg}`,
          path: { download: "R2 offload · AES-256-GCM chunks, PUT hub leg → GET device leg", upload: "R2 offload · AES-256-GCM chunks, PUT device leg → GET hub leg" },
        },
        null,
        sizes,
      );
    }

    // ---- Live relay calibration (asked for only: liveCalibration): the same hub (a throwaway identity) on the live
    // relay, then the workerd relay at the RTT measured to it, same cells, compared.
    if (transports.includes("pill-link-live-cal")) {
      res.calibration = await calibrate({ live: liveRelayUrl, client, hub, hubId, e2eKey, liveSizes, liveRuns, relayCells, relayOn, relayLegs, once, opened, workerd, probeId: files.get(Math.min(...files.keys())).id });
    }
    res.bottlenecks = bottlenecks(res);
  } catch (e) {
    say(`FAILED: ${e.stack ?? e}`);
    say(`hub log tail:\n${hub.logTail?.()}`);
    if (workerd) say(`wrangler log tail:\n${workerd.logTail?.()}`);
    res.error = String(e.stack ?? e);
  } finally {
    await cleanup();
  }
  res.took_s = round((Date.now() - started) / 1000, 1);
  const jsonPath = resolve(outDir, `${runId}.json`);
  const mdPath = resolve(outDir, `${runId}.md`);
  writeFileSync(jsonPath, JSON.stringify(res, null, 1));
  writeFileSync(mdPath, markdown(res));
  say(`wrote ${jsonPath}\n      ${mdPath}`);
  const failed = res.error || res.cells.some((c) => c.runs.some((r) => r.integrity.pass === false));
  process.exit(failed ? 1 : 0);

  async function calibrate({ live, client, hub, hubId, e2eKey, liveSizes, liveRuns, relayCells, relayOn, relayLegs, once, opened, workerd, probeId }) {
    const cal = { url: live, rows: [] };
    // The relay's round trip as the app sees it: a 1-byte `attachment.file` read through the tunnel (device → relay →
    // hub → relay → device, both legs, the relay's own handling included), the first (warming) one dropped.
    const probe = async (local, n = 20) => {
      const xs = [];
      for (let k = 0; k <= n; k++) {
        const t0 = performance.now();
        await local.pill.read("attachment.file", { attachment: probeId, offset: 0, length: 1 });
        if (k > 0) xs.push(performance.now() - t0);
      }
      return xs;
    };
    try {
      const { hostname, port, protocol } = new URL(live);
      const connectMs = await connectSamples(hostname, 8, Number(port) || (protocol === "https:" ? 443 : 80)).catch(() => []);
      const healthz = await rttSamples(`${live}/healthz`, 10);
      cal.colo = await fetch(`${live}/cdn-cgi/trace`).then((r) => r.text()).then((t) => /colo=(\w+)/.exec(t)?.[1] ?? null).catch(() => null);
      hub.relay(live);
      // At most one status read a second: pill.link allows 60 a minute per address.
      for (let k = 0; ; k++) {
        const r = await fetch(`${live}/v1/hub/${hubId}/status`, { cache: "no-store" }).catch(() => null);
        if (r?.ok && (await r.json()).online === true) break;
        if (k >= 45) throw new Error(`the throwaway hub never came online on ${live} (last status ${r?.status})`);
        await new Promise((d) => setTimeout(d, 1000));
      }
      const status = await rttSamples(`${live}/v1/hub/${hubId}/status`, 8);
      cal.rtt = { connect: summary(connectMs), healthz: summary(healthz), status: summary(status) };
      say(`live ${live}: TCP connect ${round(cal.rtt.connect.median, 1)} ms, healthz ${round(cal.rtt.healthz.median, 1)} ms, status ${round(cal.rtt.status.median, 1)} ms, colo ${cal.colo}`);
      const local = await connect(client, { kind: "relay", relayUrl: live, hubKey: e2eKey }, hub.device("bench live").token);
      opened.push(local);
      const liveProbe = await probe(local);
      const liveCells = [];
      for (const direction of directions) {
        for (const size of liveSizes) {
          const ctx = { transport: "pill-link-live", profile: null, legs: [], relay: true, stream: false, path: { download: `live ${live} · attachment.file 256 KiB pieces`, upload: `live ${live} · attachment.upload 512 KiB pieces` } };
          const rs = [];
          for (let k = 0; k < liveRuns; k++) rs.push(await once(ctx, local, direction, size, k));
          const cell = { transport: "pill-link-live", profile: null, path: ctx.path[direction], direction, size, mode: "full", runs: rs, summary: summarize(rs) };
          liveCells.push(cell);
          res.cells.push(cell);
          say(`  live ${direction} ${sizeLabel(size)} → ${round(cell.summary.MBps.median, 3)} MB/s`);
        }
      }
      await local.close();
      opened.splice(opened.indexOf(local), 1);
      hub.relay(null);
      cal.rtt.app_live = summary(liveProbe);
      if (!workerd) {
        cal.verdict = "live measured; no workerd relay in this run to compare";
        return cal;
      }
      // The same probe through workerd with no added delay: what the relay, the hub and the client cost by themselves.
      await relayOn({ rttMs: 0, jitterMs: 0 });
      const zero = await connect(client, { kind: "relay", relayUrl: `http://127.0.0.1:${relayLegs.devLeg}`, hubKey: e2eKey }, hub.device("bench cal-probe").token);
      opened.push(zero);
      const zeroProbe = await probe(zero);
      await zero.close();
      opened.splice(opened.indexOf(zero), 1);
      cal.rtt.app_workerd_0ms = summary(zeroProbe);
      // Each leg's RTT: the live round trip less workerd's own, over the two legs a round trip crosses; jitter from the
      // live probe's p5..p95 spread, shared the same way.
      const perLeg = Math.max(0.5, (cal.rtt.app_live.median - cal.rtt.app_workerd_0ms.median) / 2);
      const spread = ((percentile(liveProbe, 95) ?? 0) - (percentile(liveProbe, 5) ?? 0)) / 4;
      cal.profile = { rttMs: round(perLeg, 1), jitterMs: round(Math.max(0.5, spread), 1) };
      cal.method = "per-leg RTT = (live app round trip − workerd app round trip at 0 ms) / 2, app round trip = 1-byte attachment.file read through the tunnel";
      say(`app round trip: live ${round(cal.rtt.app_live.median, 1)} ms, workerd@0 ${round(cal.rtt.app_workerd_0ms.median, 1)} ms → ${cal.profile.rttMs} ± ${cal.profile.jitterMs} ms a leg`);
      const sim = await relayCells("pill-link-cal", cal.profile, liveSizes, { fixedRuns: liveRuns });
      for (const l of liveCells) {
        const w = sim.find((s) => s.direction === l.direction && s.size === l.size);
        const ratio = w && l.summary.MBps.median ? w.summary.MBps.median / l.summary.MBps.median : null;
        cal.rows.push({ direction: l.direction, size: l.size, live_MBps: l.summary.MBps.median, workerd_MBps: w?.summary.MBps.median ?? null, ratio, within: ratio !== null && Math.abs(ratio - 1) <= 0.15 });
      }
      const ok = cal.rows.filter((r) => r.within).length;
      cal.verdict = `${ok}/${cal.rows.length} cells within ±15% of live ${live} at ${cal.profile.rttMs} ms`;
    } catch (e) {
      cal.error = String(e.message ?? e);
      say(`calibration: ${cal.error}`);
      try {
        hub.relay(null);
      } catch {}
    }
    return cal;
  }
}

/** A cell's runs summed up: medians/p95 of time and speed, and the median run's counts. */
export function summarize(rs) {
  const wall = rs.map((r) => (r.capped ? r.extrapolated_wall_ms : r.wall_ms));
  const speed = rs.map((r) => r.MBps);
  const s = {
    wall_ms: summary(wall),
    MBps: { ...summary(speed), p5: percentile(speed, 5) },
    ttfb_ms: summary(rs.map((r) => r.ttfb_ms)),
    wire_amp: percentile(rs.map((r) => r.wire_amp), 50),
  };
  // The run whose speed is the median one (the lower middle for an even count) stands for the cell's counts.
  const order = [...rs].sort((x, y) => (x.MBps ?? 0) - (y.MBps ?? 0));
  const mid = order[Math.floor((order.length - 1) / 2)];
  if (mid?.cpu) s.cpu = mid.cpu;
  if (mid?.do) s.do = mid.do;
  if (mid?.cost) s.cost = mid.cost;
  if (mid?.r2) s.r2 = mid.r2;
  return s;
}

/** Plain lines on where the time and money go, from the cells measured. */
export function bottlenecks(res) {
  const out = [];
  const cell = (t, d, size) => res.cells.find((c) => c.transport === t && c.direction === d && c.size === size);
  const biggest = Math.max(...res.cells.map((c) => c.size));
  for (const t of ["lan", "tailscale-local", "tailscale-wan", "pill-link-eu", "pill-link-dubai"]) {
    for (const d of ["download", "upload"]) {
      const c = cell(t, d, biggest);
      if (!c) continue;
      const s = c.summary;
      const cpu = s.cpu;
      const wall = s.wall_ms.median;
      const parts = [`${t} ${d} ${sizeLabel(biggest)}: ${round(s.MBps.median, 3)} MB/s, wire ×${round(s.wire_amp, 3)}`];
      if (cpu && wall) parts.push(`client CPU ${round(cpu.sampled_ms, 0)} ms of ${round(wall, 0)} ms wall (crypto ${round(cpu.crypto_ms, 0)}, base64 ${round(cpu.base64_ms, 0)}, framing ${round(cpu.framing_ms, 0)})`);
      if (s.do) {
        const dm = s.do;
        parts.push(`DO ${dm.ws_messages_in_hub + dm.ws_messages_in_device} msgs in, ${dm.serializeAttachment_calls} serializeAttachment, ${dm.window_grants_sent} grants, ${dm.window_grants_received} grants from the hub, ${dm.pump_ticks} pump ticks, active ${dm.do_active_wall_ms} ms, billable ${dm.do_billable_ms ?? dm.do_active_wall_ms} ms (tail ${dm.do_tail_ms ?? "?"} ms)`);
      }
      if (s.cost) parts.push(`$${s.cost.usd_per_gib.toPrecision(3)}/GiB (requests ${Math.round((100 * s.cost.lines_per_gib.do_requests) / s.cost.usd_per_gib)}%, duration ${Math.round((100 * s.cost.lines_per_gib.do_duration) / s.cost.usd_per_gib)}%)`);
      out.push(parts.join(" · "));
    }
  }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
