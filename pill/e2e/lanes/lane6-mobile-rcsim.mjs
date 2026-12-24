// Lane 6: the mobile clients on Run Cloud simulators, through `rcsim` only.
// Never a local simulator or emulator.
//
// Optional: `rcsim` is an external simulator runner, not part of this
// repository. With no mobile input set the lane is skipped, never failed
// (README.md, "Mobile (Lane 6)").
//
// Each platform: rcsim create (installing the build when one is given), or
// for an uploaded Run Cloud asset `rcsim launch <platform> --asset <id>
// --idempotency-key pill-e2e-<run>-<platform>` (Android assets: `rcsim create
// android --install-asset <id>`) →
// a heartbeat at most every 15 min → open the app or the mobile URL →
// portrait, landscape and keyboard-open screenshots → the journey's steps →
// rcsim release in a `finally`, retried with backoff (2, 4, 6, 10 s: exit 3 is
// the control API briefly down), so a session is never left billing, whatever
// failed before it. Ctrl-C / SIGTERM: lib/proc.mjs runs this lane's emergency
// handler, which releases every session it knows of and then every session
// `rcsim list --json` names `pill-e2e <run id>` (a create still in flight).
//
// Inputs (any one per platform runs it; none: skipped_no_mobile_artifact):
//   PILL_E2E_IOS_APP / PILL_E2E_IOS_ASSET       an iOS simulator build (.app tar.gz/zip) or a Run Cloud asset
//   PILL_E2E_ANDROID_APK / PILL_E2E_ANDROID_ASSET  an Android build or a Run Cloud asset
//   PILL_E2E_MOBILE_URL                          the e2e hub's web client, reachable from Run Cloud
//   PILL_E2E_MOBILE_SERVE=1                      no URL given: the lane starts the app and its hub in the
//                                                sandbox and opens PILL_E2E_MOBILE_URL_TEMPLATE with {port}
//                                                filled (default http://127.0.0.1:{port}/; point it at the
//                                                address that exposes that port to Run Cloud, e.g. a .tail
//                                                name or a tunnel). The runner may also inject ctx.mobileUrl.
//   PILL_E2E_MOBILE_JOURNEY                      JSON file of steps: {do: tap|type|key|button|wait|expect|shot, ...}
//   PILL_E2E_RCSIM / PILL_E2E_RUNCLOUD           the programs (default rcsim / runcloud; tests point them at stubs)
//   PILL_E2E_RCSIM_HEARTBEAT_MS                  default 14 min

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startApp } from "../lib/app.mjs";
import { onAbort, runCommand, sleep } from "../lib/proc.mjs";

export const id = 6;
export const name = "Mobile on Run Cloud (rcsim)";

export const PLATFORMS = ["ios", "android"];

/** The default journey: the app is up, then the safe areas with the keyboard over the composer. */
export const DEFAULT_JOURNEY = [
  { do: "wait", ms: 3000 },
  { do: "expect", any: true, why: "the accessibility tree is not empty: something is drawn" },
  { do: "shot", name: "portrait" },
  { do: "rotate", to: "landscape-left" },
  { do: "wait", ms: 1500 },
  { do: "shot", name: "landscape" },
  { do: "rotate", to: "portrait" },
  { do: "keyboard" },
  { do: "wait", ms: 1000 },
  { do: "shot", name: "keyboard-open" },
  { do: "keyboard" },
];

/** Waits between release attempts: 2, 4, 6 and 10 s (five attempts). */
export const RELEASE_BACKOFF_MS = [2_000, 4_000, 6_000, 10_000];

export function mobileInputs(env = process.env, { url = env.PILL_E2E_MOBILE_URL ?? null } = {}) {
  return {
    ios: env.PILL_E2E_IOS_APP ? { install: env.PILL_E2E_IOS_APP } : env.PILL_E2E_IOS_ASSET ? { asset: env.PILL_E2E_IOS_ASSET } : url ? { url } : null,
    android: env.PILL_E2E_ANDROID_APK ? { install: env.PILL_E2E_ANDROID_APK } : env.PILL_E2E_ANDROID_ASSET ? { asset: env.PILL_E2E_ANDROID_ASSET } : url ? { url } : null,
    url,
    serve: env.PILL_E2E_MOBILE_SERVE === "1",
    urlTemplate: env.PILL_E2E_MOBILE_URL_TEMPLATE || "http://127.0.0.1:{port}/",
    journey: env.PILL_E2E_MOBILE_JOURNEY && existsSync(env.PILL_E2E_MOBILE_JOURNEY) ? JSON.parse(readFileSync(env.PILL_E2E_MOBILE_JOURNEY, "utf8")) : DEFAULT_JOURNEY,
    rcsim: env.PILL_E2E_RCSIM || "rcsim",
    runcloud: env.PILL_E2E_RUNCLOUD || "runcloud",
    heartbeatMs: Number(env.PILL_E2E_RCSIM_HEARTBEAT_MS ?? 14 * 60 * 1000),
  };
}

export function plan(ctx, lane) {
  const inp = mobileInputs();
  for (const p of PLATFORMS) {
    lane.plan(`${p}`, inp[p] ? `rcsim create ${p} (${Object.keys(inp[p]).join(", ")}) → heartbeat → ${inp.journey.length} journey steps → rcsim release in finally` : "no build or mobile URL given: would be skipped_no_mobile_artifact");
  }
}

/** Takes the signed viewer URLs out of what a Run Cloud command printed before it is kept. */
const scrub = (t) => String(t ?? "").replace(/https?:\/\/\S*(token|sig|signature|key)=\S*/gi, "[viewer-url]");

/** The session id in rcsim's JSON (or its text). */
export function sessionIdOf(text) {
  try {
    const j = JSON.parse(String(text).trim().split("\n").filter(Boolean).pop());
    return j.id ?? j.sessionId ?? j.session?.id ?? j.session_id ?? null;
  } catch {
    const m = String(text).match(/\b(?:id|session)[:= ]+([A-Za-z0-9_-]{6,})/i);
    return m ? m[1] : null;
  }
}

/** The rcsim call that makes a platform's session (pure, for the tests). */
export function createArgs(platform, input, { label, runId = label } = {}) {
  const name = `pill-e2e ${label}`;
  const purpose = "pill-e2e Lane 6: mobile clean-room, pairing, journeys and safe areas";
  if (input.asset && platform === "ios") return ["launch", platform, "--asset", input.asset, "--idempotency-key", `pill-e2e-${runId}-${platform}`, "--name", name, "--purpose", purpose, "--json"];
  const args = ["create", platform, "--name", name, "--purpose", purpose, "--json"];
  if (input.install) args.push("--install", input.install);
  if (input.asset) args.push("--install-asset", input.asset);
  return args;
}

/** Blocks the thread (shutdown only: no event loop). */
const blockFor = (ms) => {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {}
};

/** Releases one session synchronously, retried (shutdown path). */
export function releaseSync(rcsim, id, { env = process.env, attempts = 5, backoffMs = [500, 1_000, 1_500, 2_000] } = {}) {
  for (let i = 0; i < attempts; i++) {
    const r = spawnSync(rcsim, ["release", id], { env, timeout: 30_000, stdio: ["ignore", "ignore", "ignore"] });
    if (r.status === 0) return true;
    if (i < attempts - 1) blockFor(backoffMs[Math.min(i, backoffMs.length - 1)]);
  }
  return false;
}

/**
 * The lane's emergency handler: every session it knows of, then every session
 * `rcsim list --json` names with this run's label (a create still in flight),
 * released synchronously. Returns { add, remove, off, releaseAll }.
 */
export function registerRcsimCleanup({ rcsim, label, env = process.env }) {
  const ids = new Set();
  const releaseAll = () => {
    const done = [];
    for (const id of ids) if (releaseSync(rcsim, id, { env })) done.push(id);
    try {
      const l = spawnSync(rcsim, ["list", "--json"], { env, timeout: 30_000, encoding: "utf8" });
      const rows = JSON.parse(String(l.stdout || "[]"));
      for (const r of Array.isArray(rows) ? rows : []) {
        if (r?.id && String(r.name ?? "").includes(`pill-e2e ${label}`) && !done.includes(r.id) && releaseSync(rcsim, r.id, { env })) done.push(r.id);
      }
    } catch {}
    process.stderr.write(`pill-e2e: Run Cloud sessions released: ${done.join(", ") || "none held"}\n`);
    return done;
  };
  const off = onAbort(releaseAll, { order: 10, name: "rcsim release" });
  return { add: (id) => ids.add(id), remove: (id) => ids.delete(id), off, releaseAll, ids };
}

/**
 * One platform's session, start to guaranteed release. Exported for the tests.
 * @returns {Promise<{ platform: string, id: string|null, released: boolean, steps: object[], shots: string[], error: string|null }>}
 */
export async function runPlatform(platform, input, { rcsim, runcloud, journey, heartbeatMs, artifacts, label, runId = label, env = process.env, onEvent = () => {}, releaseBackoffMs = RELEASE_BACKOFF_MS, cleanup = null }) {
  const out = { platform, id: null, released: false, releaseAttempts: 0, steps: [], shots: [], heartbeats: 0, error: null };
  let timer = null;
  try {
    const args = createArgs(platform, input, { label, runId });
    const made = await runCommand(rcsim, args, { env, timeoutMs: 15 * 60 * 1000 });
    out.id = sessionIdOf(made.stdout);
    if (out.id) cleanup?.add(out.id);
    onEvent({ step: args[0], code: made.code, id: out.id });
    if (made.code !== 0 || !out.id) throw new Error(`rcsim ${args[0]} ${platform}: exit ${made.code}: ${scrub(made.stderr || made.stdout).slice(-800)}`);
    timer = setInterval(() => {
      out.heartbeats++;
      runCommand(rcsim, ["heartbeat", out.id], { env, timeoutMs: 60_000 }).catch(() => {});
    }, heartbeatMs);
    timer.unref?.();
    const rc = (...a) => runCommand(runcloud, [platform, ...a], { env, timeoutMs: 120_000 });
    if (input.url) {
      const r = await rc("open-url", input.url, "--id", out.id);
      out.steps.push({ do: "open-url", code: r.code });
      if (r.code !== 0) throw new Error(`open-url: ${scrub(r.stderr).slice(-400)}`);
    }
    for (const [i, s] of journey.entries()) {
      let r = { code: 0, stdout: "", stderr: "" };
      switch (s.do) {
        case "wait":
          await sleep(s.ms ?? 1000);
          break;
        case "tap":
          r = await rc("tap", out.id, String(s.x), String(s.y));
          break;
        case "type":
          r = await rc("type-text", out.id, String(s.text));
          break;
        case "key":
          r = await rc("press-key", out.id, String(s.key));
          break;
        case "button":
          r = await rc("press-button", out.id, String(s.button));
          break;
        case "rotate":
          r = await rc("rotate", out.id, String(s.to));
          break;
        case "keyboard":
          r = await rc("toggle-software-keyboard", out.id);
          break;
        case "expect": {
          r = await rc("accessibility-tree", out.id, "--json");
          const tree = r.stdout;
          if (r.code === 0 && s.text && !tree.includes(s.text)) r = { ...r, code: 1, stderr: `"${s.text}" is not on screen` };
          if (r.code === 0 && s.any && tree.trim().length < 3) r = { ...r, code: 1, stderr: "the accessibility tree is empty" };
          break;
        }
        case "shot": {
          const file = join(artifacts, `${platform}-${String(i).padStart(2, "0")}-${s.name ?? "shot"}.png`);
          r = await rc("screenshot", out.id, "--output", file);
          if (r.code === 0) out.shots.push(file);
          break;
        }
        default:
          r = { code: 1, stderr: `unknown step ${s.do}` };
      }
      out.steps.push({ do: s.do, ...(s.name ? { name: s.name } : {}), code: r.code, ...(r.code ? { error: scrub(r.stderr || r.stdout).slice(-300) } : {}) });
      onEvent({ step: s.do, code: r.code });
      // An unsupported action is final and noted; anything else that fails ends the journey.
      if (r.code !== 0 && !/unsupported_action/.test(r.stderr + r.stdout)) throw new Error(`step ${i} ${s.do}: ${scrub(r.stderr || r.stdout).slice(-400)}`);
    }
  } catch (e) {
    out.error = String(e?.message ?? e);
  } finally {
    if (timer) clearInterval(timer);
    if (out.id) {
      // Released whatever happened above; retried with backoff (exit 3: the control API is briefly down).
      const attempts = releaseBackoffMs.length + 1;
      for (let attempt = 0; attempt < attempts && !out.released; attempt++) {
        const r = await runCommand(rcsim, ["release", out.id], { env, timeoutMs: 120_000, signal: null });
        out.releaseAttempts = attempt + 1;
        out.released = r.code === 0;
        onEvent({ step: "release", code: r.code, attempt });
        if (!out.released && attempt < attempts - 1) await sleep(releaseBackoffMs[attempt]);
      }
      if (out.released) cleanup?.remove(out.id);
    }
  }
  return out;
}

export async function run(ctx, lane) {
  if (!ctx.plan.live && ctx.plan.mode !== "lanes") {
    lane.setStatus("skipped_live_only", "Lane 6 bills Run Cloud: it runs with --live or --lane 6");
    return;
  }
  let inp = mobileInputs(process.env, { url: process.env.PILL_E2E_MOBILE_URL ?? ctx.mobileUrl ?? null });
  let app = null;
  try {
    if (!inp.url && inp.serve) {
      // An ephemeral hub and web client of the run's own, exposed as the template says.
      app = await startApp(ctx.sandbox, { name: "lane6-app" });
      const url = inp.urlTemplate.replace("{port}", String(app.port));
      lane.note(`ephemeral hub web client on 127.0.0.1:${app.port}, opened on the simulators as ${url}`);
      inp = mobileInputs(process.env, { url });
    }
    const which = PLATFORMS.filter((p) => inp[p]);
    if (!which.length) {
      lane.setStatus("skipped_no_mobile_artifact", "no PILL_E2E_IOS_APP/_ASSET, PILL_E2E_ANDROID_APK/_ASSET, PILL_E2E_MOBILE_URL or PILL_E2E_MOBILE_SERVE=1: no mobile client to put on a simulator yet");
      for (const p of PLATFORMS) lane.skip(p, "skipped_no_mobile_artifact");
      return;
    }
    const have = await runCommand("/bin/sh", ["-c", `command -v ${inp.rcsim}`], { timeoutMs: 5_000 });
    if (have.code !== 0) {
      lane.fail("rcsim", `${inp.rcsim} is not on PATH (Run Cloud only; local simulators are not used)`);
      return;
    }
    for (const p of PLATFORMS.filter((x) => !inp[x])) lane.skip(p, "skipped_no_mobile_artifact");
    const cleanup = registerRcsimCleanup({ rcsim: inp.rcsim, label: ctx.runId });
    let sessions;
    try {
      sessions = await Promise.all(which.map((p) => runPlatform(p, inp[p], { ...inp, artifacts: ctx.sandbox.artifacts, label: ctx.runId, runId: ctx.runId, cleanup })));
    } finally {
      cleanup.off();
    }
    for (const s of sessions) {
      ctx.report.mobileChecks.sessions.push({ platform: s.platform, id: s.id, steps: s.steps, shots: s.shots, error: s.error, released: s.released, releaseAttempts: s.releaseAttempts, heartbeats: s.heartbeats });
      if (s.id) ctx.report.mobileChecks.released.push({ id: s.id, released: s.released });
      for (const shot of s.shots) {
        lane.artifact(shot, "png");
        ctx.report.visualChecks.screenshots.push({ world: "mobile", screen: shot.split("/").pop().replace(/\.png$/, ""), viewport: s.platform, theme: "device", path: shot });
      }
      if (s.id && !s.released) lane.fail(`${s.platform}-release`, `session ${s.id} was NOT released after ${s.releaseAttempts} attempts: run \`rcsim release ${s.id}\` now`);
      if (s.error) lane.fail(s.platform, s.error);
      else lane.pass(s.platform, `${s.steps.length} steps, ${s.shots.length} screenshots, released`);
    }
    writeFileSync(join(ctx.sandbox.artifacts, "mobile.json"), JSON.stringify(sessions, null, 2));
  } finally {
    if (app) await app.stop();
  }
}
