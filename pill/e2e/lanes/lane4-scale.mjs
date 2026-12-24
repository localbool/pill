// Lane 4: scale, concurrency and latency.
//
// Hub and sync engine: client/sync/bench/scale.ts (the real hub, stand-in
// nodes streaming, real client engines) at each tier, its JSON read back and
// held to the SLOs: nothing lost, nothing out of order, no copy diverged,
// latency and hub memory within budget.
//
// scale.ts strips every PILL_* variable from the hub it starts and sets its own,
// PILL_HUB_LOCAL_NODE=off among them: the real pill-node beside the hub in
// target/release would refuse the stand-ins' `sim` harness and leave turns never
// taken. More of the hub's settings go in SIM_HUB_ENV (JSON); no tier needs any.
//
// UI under load (--live, --ui-only / --ui-tier, or PILL_E2E_UI_SCALE=1):
// lib/scale-ui.mjs against the app with a tier's threads written straight to
// the hub's command socket, while threads stream.

import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { appPrereqs, startApp } from "../lib/app.mjs";
import { findChrome } from "../lib/chrome.mjs";
import { PILL_ROOT, locateBinaries, openCommandSocket, seedUiLoad } from "../lib/hub.mjs";
import { runCommand, sleep } from "../lib/proc.mjs";
import { measureUi, UI_SLOS } from "../lib/scale-ui.mjs";
import { checkSlos } from "../lib/stats.mjs";

export const id = 4;
export const name = "Scale, concurrency & latency";

const SYNC = join(PILL_ROOT, "client/sync");

/**
 * The tiers of the spec, as scale.ts settings. SIM_SECONDS kept short at S: it
 * is the PR gate. Each hot thread gets a message every SIM_TURN_EVERY_S
 * (spread evenly) and a turn lasts SIM_TURN_PIECES × SIM_PIECE_MS, so about
 * SIM_HOT × turn / every turns stream at once: ~50 at S, ~500 at M, ~2500 at L.
 */
export const TIERS = {
  // S, the PR gate: ~50 turns at once (2 s each, a message every 4 s to each of 100 hot threads) at ~500
  // pieces a second, under the ~667 a second the bench's own defaults send.
  S: { SIM_PROJECTS: 50, SIM_THREADS: 1000, SIM_HOT: 100, SIM_CLIENTS: 10, SIM_CLIENT_PROCS: 2, SIM_NODES: 2, SIM_SECONDS: 20, SIM_SATURATE_S: 5, SIM_RATE: 200, SIM_CHANNELS: 10, SIM_TURN_EVERY_S: 4, SIM_TURN_PIECES: 20, SIM_PIECE_MS: 100, SIM_DEADLINE_S: 600 },
  M: { SIM_PROJECTS: 200, SIM_THREADS: 5000, SIM_HOT: 1000, SIM_CLIENTS: 24, SIM_CLIENT_PROCS: 4, SIM_NODES: 8, SIM_SECONDS: 60, SIM_SATURATE_S: 15, SIM_RATE: 600, SIM_TURN_EVERY_S: 6, SIM_TURN_PIECES: 40, SIM_PIECE_MS: 75, SIM_DEADLINE_S: 1800 },
  L: { SIM_PROJECTS: 500, SIM_THREADS: 25000, SIM_HOT: 5000, SIM_CLIENTS: 50, SIM_CLIENT_PROCS: 8, SIM_NODES: 16, SIM_SECONDS: 90, SIM_SATURATE_S: 20, SIM_RATE: 1000, SIM_TURN_EVERY_S: 8, SIM_TURN_PIECES: 40, SIM_PIECE_MS: 100, SIM_DEADLINE_S: 3600 },
};

/**
 * scale.ts's environment for a tier: the tier's settings (each overridable as
 * PILL_E2E_<TIER>_<SETTING>), the programs it runs, and where it writes. Pure,
 * so the tests can hold it.
 */
export function scaleEnv(tier, { env = process.env, out = null, hub = null, standIn = null } = {}) {
  if (!TIERS[tier]) throw new Error(`no tier ${tier}`);
  const settings = Object.fromEntries(Object.entries(TIERS[tier]).map(([k, v]) => [k, String(env[`PILL_E2E_${tier}_${k}`] ?? v)]));
  return {
    ...settings,
    ...(out ? { SIM_OUT: out } : {}),
    ...(hub ? { SIM_HUB: hub } : {}),
    ...(standIn ? { SIM_NODE: standIn } : {}),
  };
}

/** Budgets per tier (PILL_E2E_SLO_<TIER>_<METRIC> overrides a limit). */
export const SLOS = {
  S: { writeToClientP95Ms: 250, livePieceP95Ms: 250, hubRssPeakMiB: 768 },
  M: { writeToClientP95Ms: 750, livePieceP95Ms: 500, hubRssPeakMiB: 2048 },
  L: { writeToClientP95Ms: 2000, livePieceP95Ms: 1500, hubRssPeakMiB: 6144 },
};

/**
 * Tier S hub memory scales with what the hub holds: SIM_SATURATE_S writes as
 * fast as the box allows, so a faster host ends with several times the
 * revisions (Boat 18,899 revs / 215 MiB, Home 65,691 / 629 MiB and 90,208 /
 * 810 MiB, ~9-12 KiB a revision). The ceiling is 256 MiB plus 12 KiB per hub
 * revision; the flat SLOS.S figure applies when the revision is not reported.
 */
export const HUB_RSS_BASE_MIB = 256;
export const HUB_RSS_KIB_PER_REV = 12;

/**
 * The hub RSS ceiling a tier is held to: { limit, source } where source is
 * "env" (PILL_E2E_SLO_<TIER>_HUBRSSPEAKMIB set), "revision" (Tier S, scaled by
 * hubRevision) or "flat" (SLOS).
 */
export function hubRssBudget(m, tier, env = process.env) {
  const override = env[`PILL_E2E_SLO_${tier}_HUBRSSPEAKMIB`];
  if (override !== undefined && override !== "") return { limit: Number(override), source: "env" };
  const rev = m?.hubRevision;
  if (tier === "S" && typeof rev === "number" && Number.isFinite(rev) && rev >= 0) {
    return { limit: Math.round((HUB_RSS_BASE_MIB + (rev * HUB_RSS_KIB_PER_REV) / 1024) * 10) / 10, source: "revision" };
  }
  return { limit: SLOS[tier].hubRssPeakMiB, source: "flat" };
}

/** Whether the UI scale driver runs, and on which tier. */
export function uiPlan(plan, env = process.env) {
  const on = !!(plan.live || plan.uiOnly || plan.uiTier || env.PILL_E2E_UI_SCALE === "1");
  const tier = plan.uiTier ?? (plan.tiers?.includes("M") ? "M" : plan.tiers?.[0] ?? "S");
  return { on, tier };
}

export function plan(ctx, lane) {
  for (const t of ctx.plan.tiers) lane.plan(`scale-tier-${t}`, `scale.ts with ${JSON.stringify(scaleEnv(t, { env: {} }))}; zero lost/out-of-order/diverged; p95 budgets ${JSON.stringify(SLOS[t])}${t === "S" ? ` (hub RSS: ${HUB_RSS_BASE_MIB} MiB + ${HUB_RSS_KIB_PER_REV} KiB per hub revision, flat ${SLOS.S.hubRssPeakMiB} MiB if unreported)` : ""}`);
  const ui = uiPlan(ctx.plan);
  lane.plan(`ui-scale${ui.on ? `-${ui.tier}` : ""}`, `${ui.on ? "" : "--live / --ui-only / --ui-tier only: "}headless Chrome over CDP, threads seeded over the hub socket, typing while streaming: hydration, thread switch, scroll FPS, typing latency, DOM/heap (${UI_SLOS.map((s) => `${s.metric}${s.op}${s.limit}`).join(", ")})`);
}

/** The metrics the report keeps from one scale.ts result. */
export function extractScale(r) {
  return {
    projects: r.scale?.projects,
    // What was seeded (scale.threads), not what was left at the end.
    threadsSeeded: r.scale?.threads_seeded ?? r.config?.threads ?? r.scale?.threads,
    threadsAtEnd: r.scale?.threads_at_end ?? r.scale?.threads,
    clients: r.scale?.clients,
    nodes: r.scale?.nodes,
    writesPerS: r.sustained?.writes_per_s,
    writeToClientP50Ms: r.sustained?.write_to_client_ms?.p50,
    writeToClientP95Ms: r.sustained?.write_to_client_ms?.p95,
    writeToClientP99Ms: r.sustained?.write_to_client_ms?.p99,
    saturateWritesPerS: r.saturate?.writes_per_s,
    livePieceP50Ms: r.turns?.live_piece_ms?.p50,
    livePieceP95Ms: r.turns?.live_piece_ms?.p95,
    livePieceP99Ms: r.turns?.live_piece_ms?.p99,
    coldStartAloneMs: r.cold_start?.alone?.caughtUpMs ?? null,
    coldStartHerdP95Ms: r.cold_start?.herd?.each_caught_up_ms?.p95,
    reconnectP95Ms: r.reconnect?.caught_up_ms?.p95,
    hubRssPeakMiB: r.hub_memory?.rss_mib_peak,
    // Why hub memory differs between hosts: the saturate phase writes as fast as the box allows.
    hubRevision: r.scale?.hub_revision,
    saturateWrites: r.saturate?.writes,
    errorsTotal: r.errors?.total,
    refused: r.errors?.refused,
    neverReached: r.errors?.never_reached,
    copyErrors: r.errors?.copies?.length ?? 0,
    pieceErrors: r.errors?.pieces?.length ?? 0,
    outOfOrder: (r.errors?.copies ?? []).filter((c) => /out of order/.test(c)).length,
    piecesSent: r.turns?.pieces_sent,
    piecesAcked: r.turns?.pieces_acked,
    turnsNeverTaken: r.turns?.never_taken,
  };
}

export function judgeScale(m, tier, env = process.env) {
  const lim = (k) => Number(env[`PILL_E2E_SLO_${tier}_${k.toUpperCase()}`] ?? SLOS[tier][k]);
  const rss = hubRssBudget(m, tier, env);
  const broken = checkSlos(m, [
    { metric: "errorsTotal", op: "<=", limit: 0, required: true },
    { metric: "outOfOrder", op: "<=", limit: 0 },
    { metric: "copyErrors", op: "<=", limit: 0 },
    { metric: "turnsNeverTaken", op: "<=", limit: 0, required: true },
    { metric: "writeToClientP95Ms", op: "<", limit: lim("writeToClientP95Ms"), required: true },
    { metric: "livePieceP95Ms", op: "<", limit: lim("livePieceP95Ms") },
    { metric: "hubRssPeakMiB", op: "<", limit: rss.limit, basis: rss.source === "revision" ? `${HUB_RSS_BASE_MIB} MiB + ${HUB_RSS_KIB_PER_REV} KiB × ${m.hubRevision} hub revisions` : rss.source },
  ]);
  if (m.piecesSent !== undefined && m.piecesAcked !== undefined && m.piecesSent !== m.piecesAcked) broken.push({ metric: "piecesAcked", op: "==", limit: m.piecesSent, value: m.piecesAcked });
  return broken;
}

/** scale.js built and newer than scale.ts; builds it (tsc) when the dependencies are there. */
async function ensureScaleBuilt(env) {
  const js = join(SYNC, "dist/bench/scale.js");
  const ts = join(SYNC, "bench/scale.ts");
  if (existsSync(js) && statSync(js).mtimeMs >= statSync(ts).mtimeMs) return { js };
  if (!existsSync(join(SYNC, "node_modules"))) return { error: "client/sync has no node_modules: run `npm -C client/sync ci` first (offbox)" };
  const r = await runCommand("npm", ["run", "build"], { cwd: SYNC, env, timeoutMs: 300_000 });
  if (r.code !== 0) return { error: `client/sync build failed: ${(r.stderr || r.stdout).slice(-1500)}` };
  return { js };
}

export async function run(ctx, lane) {
  const bins = ctx.bins ?? locateBinaries(ctx.plan.binDir ?? undefined);
  if (!bins.hub || !bins.standIn) {
    lane.fail("binaries", "pill-hub and stand_in_node are needed (cargo build --release -p pill-hub && cargo build --release -p pill-sync --example stand_in_node)");
    return;
  }
  const tiers = ctx.plan.uiOnly ? [] : ctx.plan.tiers;
  const built = tiers.length ? await ensureScaleBuilt(ctx.sandbox.env()) : { js: null };
  for (const tier of tiers) {
    if (built.error) {
      lane.fail(`scale-tier-${tier}`, built.error);
      continue;
    }
    await lane.check(`scale-tier-${tier}`, async () => {
      const out = join(ctx.sandbox.artifacts, `scale-${tier}.json`);
      const settings = scaleEnv(tier, { out, hub: bins.hub, standIn: bins.standIn });
      const env = ctx.sandbox.env(settings);
      const timeoutMs = (Number(settings.SIM_DEADLINE_S) + 120) * 1000;
      const r = await runCommand(process.execPath, [built.js], { cwd: SYNC, env, timeoutMs });
      lane.artifact(out, "json", `scale.ts tier ${tier}`);
      if (!existsSync(out)) throw new Error(`scale.ts wrote no result (exit ${r.code}${r.timedOut ? ", timed out" : ""}): ${(r.stderr || r.stdout).slice(-1500)}`);
      const m = extractScale(JSON.parse(readFileSync(out, "utf8")));
      const broken = judgeScale(m, tier);
      const rss = hubRssBudget(m, tier);
      m.hubRssBudgetMiB = rss.limit;
      m.hubRssBudgetSource = rss.source;
      ctx.report.scaleMetrics[tier] = { ...m, status: broken.length || r.code !== 0 ? "fail" : "pass", broken };
      for (const [k, v] of Object.entries(m)) if (v !== undefined && k !== "hubRssBudgetSource") lane.metric(`${tier}.${k}`, v);
      if (r.code !== 0 && !broken.length) broken.push({ metric: "exit", value: r.code, why: (r.stderr || "").slice(-400) });
      if (broken.length) throw new Error(`SLOs broken: ${JSON.stringify(broken).slice(0, 1200)}`);
      return `${m.threadsSeeded} threads seeded, ${m.clients} clients, ${m.nodes} nodes: write→client p95 ${m.writeToClientP95Ms} ms, live piece p95 ${m.livePieceP95Ms} ms, hub RSS ${m.hubRssPeakMiB?.toFixed?.(0)} MiB < ${rss.limit} MiB (${rss.source === "revision" ? `${HUB_RSS_BASE_MIB} MiB + ${HUB_RSS_KIB_PER_REV} KiB × ${m.hubRevision} revs` : rss.source === "env" ? "PILL_E2E_SLO override" : "flat"}; ${m.saturateWrites ?? "?"} saturate writes), ${m.turnsNeverTaken} turns never taken, 0 lost`;
    });
  }

  // ------------------------------------------------------------------ UI scale
  const ui = uiPlan(ctx.plan);
  if (!ui.on) {
    lane.skip("ui-scale", "skipped_live_only", "runs with --live, --ui-only, --ui-tier (or PILL_E2E_UI_SCALE=1)");
    return;
  }
  const missing = appPrereqs();
  const chrome = findChrome();
  if (missing.length || !chrome) {
    lane.fail(`ui-scale-${ui.tier}`, `needs ${[...missing, ...(chrome ? [] : ["a headless Chrome (PILL_CHROME_BIN, CHROME or CHROME_PATH)"])].join(", ")}`);
    return;
  }
  const threads = Number(process.env.PILL_E2E_UI_THREADS ?? (ui.tier === "S" ? 1000 : ui.tier === "M" ? 5000 : 10000));
  const hot = Number(process.env.PILL_E2E_UI_HOT ?? (ui.tier === "S" ? 20 : 60));
  await lane.check(`ui-scale-${ui.tier}`, async () => {
    // The demo's own small workspace (and one long thread), then the tier's threads over the hub socket.
    const app = await startApp(ctx.sandbox, { threads: 0, long: 1, entries: 500, name: "lane4-app", readyMs: 900_000 });
    let streaming = null;
    try {
      const project = app.world.projects?.[0];
      if (!project) throw new Error(`the demo seeded no project: ${JSON.stringify(app.world).slice(0, 300)}`);
      const seeded = await seedUiLoad(app.hubData, { project, threads, posts: Number(process.env.PILL_E2E_UI_POSTS ?? 300) });
      lane.metric("uiSeedMs", seeded.ms);
      lane.metric("uiThreadsSeeded", seeded.threads.length);
      lane.metric("uiBoardPosts", seeded.posts);
      if (seeded.threads.length < threads) throw new Error(`seeded ${seeded.threads.length} of ${threads} threads: ${JSON.stringify(seeded.refused)}`);
      // Busy threads streaming all the while: a message to a hot thread every few hundred ms.
      // The demo's own threads (but the one typed in) and the seeded ones, so streaming does not hang on one kind.
      const busy = [...(app.world.threads ?? []).slice(1, 1 + Math.ceil(hot / 2)), ...seeded.threads.slice(0, hot)];
      const world = { ...app.world, threads: [...(app.world.threads ?? []), ...seeded.threads], boardChannel: seeded.channel, boardPosts: seeded.posts, hot: busy, projectThreads: seeded.threads.length };
      // Streaming starts once the quiet switches are measured: typing and scrolling are measured under it.
      const m = await measureUi({ ...app, world }, { chrome, tmp: ctx.sandbox.tmp, startLoad: async () => (streaming = await streamWhileMeasuring(app.hubData, busy)) });
      m.uiSeedMs = seeded.ms;
      m.streamedMessages = streaming?.sent() ?? 0;
      m.streamErrors = streaming?.errors() ?? ["streaming never started"];
      if (Number.isFinite(m.threadSwitchUnderLoadP95Ms) && m.threadSwitchUnderLoadP95Ms >= 50) lane.checks.push({ name: `ui-scale-${ui.tier}-switch-under-load`, status: "warn", ms: 0, detail: `thread switch p95 ${m.threadSwitchUnderLoadP95Ms} ms (p50 ${m.threadSwitchUnderLoad?.p50} ms) while ${busy.length} threads stream (advisory; the quiet switch SLO is ${m.threadSwitchP95Ms} ms)` });
      if (m.domNodesSidebarExpanded > 20_000) lane.checks.push({ name: `ui-scale-${ui.tier}-sidebar-expanded`, status: "warn", ms: 0, detail: `every "Show N more" list opened: ${m.domNodesSidebarExpanded} DOM nodes for ${m.sidebarRows} sidebar rows (the sidebar is not virtualized once a list is opened; advisory)` });
      ctx.report.uiMetrics[ui.tier] = m;
      for (const k of ["firstLoadMs", "coldHydrationMs", "sidebarThreads", "sidebarRows", "threadSwitchP50Ms", "threadSwitchP95Ms", "threadSwitchUnderLoadP95Ms", "sidebarFps", "boardFps", "typingP95Ms", "domNodes", "domNodesSidebarExpanded", "jsHeapMB", "streamedMessages"]) lane.metric(`ui.${k}`, m[k] ?? null);
      if (!m.streamedMessages) m.slosBroken.push({ metric: "streamedMessages", op: ">", limit: 0, value: 0, why: `no thread streamed while the UI was measured: ${JSON.stringify(m.streamErrors).slice(0, 400)}` });
      if (m.slosBroken.length) throw new Error(`UI SLOs broken: ${JSON.stringify(m.slosBroken)}`);
      return `${seeded.threads.length} threads seeded in ${seeded.ms} ms; ${m.streamedMessages} messages streamed while measuring: switch p95 ${m.threadSwitchP95Ms} ms, sidebar ${m.sidebarFps} FPS, board ${m.boardFps} FPS, typing p95 ${m.typingP95Ms} ms, ${m.domNodes} DOM nodes, ${m.jsHeapMB} MB heap`;
    } finally {
      streaming?.stop();
      await app.stop();
    }
  });
}

/** Keeps `threads` busy: each is sent a message in turn over the hub socket until stopped. */
async function streamWhileMeasuring(data, threads, everyMs = Number(process.env.PILL_E2E_UI_STREAM_MS ?? 250)) {
  const sock = await openCommandSocket(data, { conns: 2 });
  let n = 0;
  const errors = [];
  let stopped = false;
  const loop = (async () => {
    for (let i = 0; !stopped && threads.length; i++) {
      const thread = threads[i % threads.length];
      const a = await sock.cmd("thread.send", { thread, text: `Keep streaming (${i}).` });
      if (a?.ok) n++;
      else if (errors.length < 3) errors.push(String(a?.error ?? JSON.stringify(a)).slice(0, 200));
      await sleep(everyMs);
    }
  })();
  return {
    sent: () => n,
    errors: () => errors,
    stop() {
      stopped = true;
      loop.catch(() => {});
      sock.close();
    },
  };
}
