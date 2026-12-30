#!/usr/bin/env node
// How long https://app.pill.link takes to start for a device already paired through pill.link, and what it fetches: the
// built app, served as Cloudflare Pages serves it, in a real Chrome, over a real relay to a real hub. README.md says
// how to run it and what the numbers mean.
//
//   CHROME=<chrome-headless-shell> node bench/pill-link/app-boot-bench.mjs --pill-link=<pill-link checkout>
//        [--rtts=0,80,250] [--rounds=5] [--loads=3] [--html-delay-ms=0] [--quick] [--out=<folder>] [--run-id=<name>]
//   node bench/pill-link/app-boot-bench.mjs --compare <before.json>[,<again.json>] <after.json>[,<again.json>]

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { Chrome } from "./lib/cdp.mjs";
import { combine, compareFiles, markdown, metric } from "./lib/report.mjs";
import { resultBase, vendored } from "./lib/run.mjs";
import { serve } from "./lib/static-host.mjs";
import { round, summary } from "./lib/stats.mjs";
import { PILL, World } from "./lib/world.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const DIST = join(PILL, "client/app/dist");
const ORIGIN = "https://app.pill.link";
const RELAY = "https://pill.link";
const LOAD_MOST = 60_000;

const say = (words) => console.error(`${new Date().toISOString().slice(11, 19)} ${words}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * In the page before any script of its own: the device's pairing, kept as the app keeps it (once: a later load reads
 * back what the app made of it), and an ear on what the app's worker tells the page (`ToPage` in
 * client/sync/src/protocol.ts), for when it first says it is caught up, on the page's clock. The app runs as it ships:
 * its test hooks would fetch every later screen at once.
 */
const inPage = (config) => `(() => {
  if (location.origin !== ${JSON.stringify(ORIGIN)} || window.top !== window) return;
  if (!localStorage.getItem("pill.hub")) localStorage.setItem("pill.hub", ${JSON.stringify(JSON.stringify(config))});
  window.Worker = class extends Worker {
    constructor(...args) {
      super(...args);
      this.addEventListener("message", ({ data }) => {
        if (data?.op !== "status") return;
        window.__benchStatus = data.status;
        if (data.status.caughtUp && data.status.line === "open") window.__benchReady ??= performance.now();
      });
    }
  };
})();`;

/** One load of the app in `context`, watched from the network: its moments, in ms from asking for the page. */
async function loadOnce(chrome, context, config) {
  const { targetId } = await chrome.send("Target.createTarget", { url: "about:blank", browserContextId: context });
  const { sessionId: page } = await chrome.send("Target.attachToTarget", { targetId, flatten: true });
  const at = {};
  const requests = new Map();
  const ours = new Set([page]);
  const first = (name, t) => (at[name] ??= t);
  const off = chrome.on((method, p, session) => {
    if (!ours.has(session)) return;
    if (method === "Target.attachedToTarget") {
      // The engine's worker, and the service worker: held at their start until they are listened to.
      ours.add(p.sessionId);
      chrome.send("Network.enable", {}, p.sessionId).catch(() => {});
      chrome.send("Runtime.runIfWaitingForDebugger", {}, p.sessionId).catch(() => {});
    } else if (method === "Network.requestWillBeSent") {
      if (p.type === "Document" && session === page) first("start", p.timestamp);
      requests.set(`${session} ${p.requestId}`, { url: p.request.url, at: p.timestamp, bytes: 0 });
    } else if (method === "Network.responseReceived") {
      const r = requests.get(`${session} ${p.requestId}`);
      if (r) r.cached ||= !!(p.response.fromDiskCache || p.response.fromPrefetchCache || p.response.fromServiceWorker);
    } else if (method === "Network.requestServedFromCache") {
      const r = requests.get(`${session} ${p.requestId}`);
      if (r) r.cached = true;
    } else if (method === "Network.loadingFinished") {
      const r = requests.get(`${session} ${p.requestId}`);
      if (r) Object.assign(r, { done: p.timestamp, bytes: p.encodedDataLength });
    } else if (method === "Page.domContentEventFired") first("dom", p.timestamp);
    else if (method === "Page.lifecycleEvent" && p.name === "firstContentfulPaint") first("paint", p.timestamp);
    else if (method === "Network.webSocketWillSendHandshakeRequest") first("dial", p.timestamp);
    else if (method === "Network.webSocketHandshakeResponseReceived") first("open", p.timestamp);
  });
  try {
    await chrome.send("Page.enable", {}, page);
    await chrome.send("Page.setLifecycleEventsEnabled", { enabled: true }, page);
    await chrome.send("Network.enable", {}, page);
    await chrome.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, page);
    await chrome.send("Page.addScriptToEvaluateOnNewDocument", { source: inPage(config) }, page);
    await chrome.send("Page.navigate", { url: `${ORIGIN}/` }, page);
    const run = async (expression) => (await chrome.send("Runtime.evaluate", { expression, returnByValue: true }, page)).result?.value;
    const end = Date.now() + LOAD_MOST;
    while (!(await run("window.__benchReady ?? 0"))) {
      if (Date.now() > end) throw new Error(`the app was not caught up in ${LOAD_MOST} ms: ${JSON.stringify(at)}\n${await run("JSON.stringify(window.__benchStatus)")}\n${await run("document.body.innerText.slice(0, 500)")}`);
      await sleep(50);
    }
    // The page's clock starts at its navigation; the network's says when that was.
    const ready = await run("window.__benchReady");
    const domOnPage = await run("performance.getEntriesByType('navigation')[0].domContentLoadedEventStart");
    // What a real visit leaves behind before the next: the copy saved, the workers settled.
    await sleep(2_500);
    const ms = (t) => (t === undefined ? null : (t - at.start) * 1000);
    const syncReady = ms(at.dom) + ready - domOnPage;
    const all = [...requests.values()];
    const asked = all.filter((r) => ms(r.at) <= syncReady && r.url.startsWith("https:"));
    // Kept and still good: nothing of it crossed the wire. (One the host was asked about again, and said was unchanged, did.)
    const reused = asked.filter((r) => r.cached && r.bytes === 0);
    const guard = all.find((r) => r.url === `${ORIGIN}/boot-guard.js`);
    const upTo = (limit) => all.filter((r) => r.done !== undefined && ms(r.done) <= limit).reduce((a, r) => a + r.bytes, 0);
    return {
      dom_content_loaded: ms(at.dom),
      first_paint: ms(at.paint),
      blocking_script: guard?.done === undefined ? 0 : (guard.done - guard.at) * 1000,
      ws_dial: ms(at.dial),
      ws_open: ms(at.open),
      sync_ready: syncReady,
      html_bytes: all.find((r) => r.url === `${ORIGIN}/`)?.bytes ?? 0,
      boot_bytes: upTo(syncReady),
      boot_requests: asked.length - reused.length,
      reused_requests: reused.length,
    };
  } finally {
    off();
    await chrome.send("Target.closeTarget", { targetId }).catch(() => {});
  }
}

const UNITS = { html_bytes: "bytes", boot_bytes: "bytes", boot_requests: "requests", reused_requests: "requests" };

async function boot(world, chrome, loads) {
  const runs = { cold: [], repeat: [] };
  // One load first, thrown away: Chrome's own start and its code for all of this.
  for (let i = -1; i < loads; i++) {
    const { browserContextId: context } = await chrome.send("Target.createBrowserContext");
    const { token } = world.hub.device(`boot ${i + 2}`);
    const hubId = await world.client.tunnel.hubIdFromKey(world.e2eKey);
    const config = { mode: "relay", url: `${RELAY}/pair/${hubId}`, token, relayUrl: RELAY, hubKey: world.e2eKey, hubId };
    const cold = await loadOnce(chrome, context, config);
    const repeat = await loadOnce(chrome, context, config);
    // `/assets/*` is kept for a year (dist/_headers): a repeat visit that reuses none of it is not one.
    if (repeat.reused_requests === 0) throw new Error("the repeat visit reused nothing the first one fetched: this Chrome is not keeping what it may");
    await chrome.send("Target.disposeBrowserContext", { browserContextId: context });
    if (i < 0) continue;
    runs.cold.push(cold);
    runs.repeat.push(repeat);
  }
  return Object.entries(runs).flatMap(([name, all]) =>
    Object.keys(all[0]).map((key) => metric(`${name}.${key}`, UNITS[key] ?? "ms", key === "reused_requests" ? "higher" : "lower", summary(all.map((r) => r[key]).filter((v) => v !== null), key in UNITS ? 0 : 1))),
  );
}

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
      rtts: { type: "string", default: "0,80,250" },
      loads: { type: "string" },
      rounds: { type: "string" },
      "html-delay-ms": { type: "string", default: "0" },
      quick: { type: "boolean", default: false },
      out: { type: "string", default: join(HERE, "results") },
      "run-id": { type: "string" },
      compare: { type: "boolean", default: false },
    },
  });
  if (a.compare) {
    console.log(compareFiles(positionals));
    return;
  }
  const rtts = a.rtts.split(",").filter(Boolean).map(Number);
  const loads = Number(a.loads ?? (a.quick ? 1 : 3));
  const rounds = Number(a.rounds ?? (a.quick ? 1 : 5));
  const htmlDelayMs = Number(a["html-delay-ms"]);
  if ([...rtts, htmlDelayMs].some((n) => !(n >= 0)) || ![loads, rounds].every((n) => Number.isInteger(n) && n >= 1)) throw new Error("--rtts, --loads, --rounds and --html-delay-ms take numbers");
  const cf = a["pill-link"] ? resolve(a["pill-link"], "cf") : "";
  const bins = { hub: join(PILL, "target/release/pill-hub"), cf };
  if (!process.env.CHROME) throw new Error("CHROME is not set: the path client/sync/bench/chrome.sh prints");
  if (!existsSync(join(DIST, "index.html"))) throw new Error(`no built app at ${DIST}: run.sh builds everything first`);
  if (!existsSync(bins.hub)) throw new Error(`no pill-hub at ${bins.hub}: run.sh builds everything first`);
  if (!existsSync(join(cf, "node_modules/wrangler"))) throw new Error("--pill-link=<a pill-link checkout> with `npm ci` done in its cf/");

  const started = new Date();
  const report = {
    schema: "bench@1",
    suite: "pill-link-app-boot",
    title: "app.pill.link boot benchmark",
    commit: process.env.BENCH_COMMIT || git(PILL),
    pill_link_commit: process.env.BENCH_PILL_LINK_COMMIT || git(cf),
    vendored_pill_link: vendored(join(PILL, "vendor/pill-link")),
    started: started.toISOString(),
    scale: a.quick ? "quick" : "full",
    host: { cpu: os.cpus()[0]?.model, cpus: os.cpus().length, memory_gib: round(os.totalmem() / 2 ** 30, 1), kernel: os.release(), node: process.version },
    network: { rtt_ms: "the page: device to host and back; the relay: device to hub and back, half on each leg", html_delay_ms: htmlDelayMs },
    rounds,
    settings: { loads },
    cells: [],
  };
  const all = rtts.map((rttMs) => ({ rttMs, taken: [] }));
  for (let i = 1; i <= rounds; i++) {
    for (const { rttMs, taken } of all) {
      say(`round ${i} of ${rounds}: boot ${rttMs} ms`);
      // TLS is real here (lib/static-host.mjs), so a dial waits for its TCP connect alone.
      const world = await World.start({ relay: "cf", rttMs, handshakeRtts: 1, seed: a.quick ? 40 : 400, bins });
      let host = null;
      let chrome = null;
      try {
        host = await serve({ dist: DIST, dir: world.work, relay: world.relayPort, htmlDelayMs });
        let ports = { app: host.appPort, relay: host.relayPort };
        if (rttMs > 0) ports = await world.distance([{ name: "app", target: `127.0.0.1:${host.appPort}`, rttMs, handshakeRtts: 1 }, { name: "relay", target: `127.0.0.1:${host.relayPort}`, rttMs: rttMs / 2, handshakeRtts: 1 }]);
        const rules = [`MAP app.pill.link:443 127.0.0.1:${ports.app}`, `MAP pill.link:443 127.0.0.1:${ports.relay}`, "MAP * ~NOTFOUND", "EXCLUDE 127.0.0.1"];
        chrome = await Chrome.start(process.env.CHROME, [`--ignore-certificate-errors-spki-list=${host.pin}`, `--host-resolver-rules=${rules.join(", ")}`]);
        taken.push(await boot(world, chrome, loads));
      } catch (e) {
        console.error(world.logs());
        throw e;
      } finally {
        await chrome?.stop();
        host?.stop();
        await world.stop();
      }
    }
  }
  report.cells = all.map(({ rttMs, taken }) => ({ relay: "cf", rtt_ms: rttMs, scenario: "boot", metrics: combine(taken) }));
  report.took_s = round((Date.now() - started) / 1000, 0);
  mkdirSync(a.out, { recursive: true });
  const base = resultBase({ out: a.out, suite: "app-boot", runId: a["run-id"], started, commit: report.commit });
  writeFileSync(`${base}.json`, `${JSON.stringify(report, null, 1)}\n`);
  writeFileSync(`${base}.md`, markdown(report));
  console.log(markdown(report));
  say(`wrote ${base}.json and .md`);
  process.exit(0);
}

await main();
