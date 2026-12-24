// Category 4: idle stop / pause and warm resume. A sandbox with work in it
// is stopped (then killed), shows `stopped`, is resumed to `running` with its
// work folder and HOME as they were and the same credential still
// accepted (no auth drift), its endpoint reachable again; then a sandbox
// gone at the provider (destroyed, or its snapshot expired) answers
// `not_found` / `snapshot_expired` to resume and a fresh one is made, as the
// hub does. On the test hub: the member's Stop and Wake (`sandbox.stop`,
// `sandbox.wake`).

import { sleep } from "../../lib/proc.mjs";
import { HEALTH_PATH, httpGet, startProbe, urlAt } from "../lib/probe.mjs";
import { skip } from "../lib/scorecard.mjs";
import { box, drop, needCap, needField, needHub, needLifecycle, needMock } from "./common.mjs";
import { probePort } from "./cat3-thread-lifecycle.mjs";

export const id = 4;

async function waitRunning(p, sid, ms = 180_000) {
  const end = Date.now() + ms;
  for (;;) {
    const s = await p.ok(["status", "--", sid]);
    if (s.state === "running") return;
    if (Date.now() > end) throw new Error(`still ${s.state} after resume`);
    await sleep(1500);
  }
}

async function resumeToRunning(p, sid) {
  const r = await p.ok(["resume", "--", sid], { extraEnv: { PILL_SANDBOX_TIMEOUT_S: "120" } });
  if (!["running", "starting"].includes(r.state)) throw new Error(`resume answered ${r.state}`);
  if (r.state === "starting") await waitRunning(p, sid);
  return r.state;
}

async function waitStopped(p, sid, ms = 120_000) {
  const end = Date.now() + ms;
  for (;;) {
    const s = await p.ok(["status", "--", sid]);
    if (s.state === "stopped") return;
    if (Date.now() > end) throw new Error(`still ${s.state} after stop`);
    await sleep(1500);
  }
}

export async function run(ctx, cat) {
  const p = ctx.plugin;
  let sid = null;
  try {
    await cat.check("stop-resume-keeps-work", async () => {
      needLifecycle(ctx);
      needField(ctx, "stop_action");
      needCap(ctx, "resume");
      sid = (await box(ctx, "c4-idle")).id;
      const marker = `pill-e2e-${ctx.runId}-${Date.now()}`;
      const w = await p.call(["exec", "--", sid, "sh", "-c", `mkdir -p keep/deep && echo ${marker} > keep/deep/work.txt && echo ${marker} > "$HOME/.pill-e2e-session"`]);
      if (w.code !== 0) throw new Error(`writing work: exit ${w.code}`);
      const stopped = await p.ok(["stop", "--", sid]);
      if (stopped.state !== "stopped") await waitStopped(p, sid);
      const st = await p.ok(["status", "--", sid]);
      if (st.state !== "stopped") throw new Error(`status after stop: ${st.state}`);
      const t0 = Date.now();
      const said = await resumeToRunning(p, sid);
      cat.metric("resumeMs", Date.now() - t0);
      const r = await p.call(["exec", "--", sid, "sh", "-c", 'cat keep/deep/work.txt; cat "$HOME/.pill-e2e-session"']);
      const lines = r.stdout.trim().split("\n");
      if (r.code !== 0 || lines[0] !== marker) throw new Error("the work folder did not survive stop/resume");
      if (lines[1] !== marker) throw new Error("HOME (session state) did not survive stop/resume");
      // Running already: resume says so.
      const again = await p.ok(["resume", "--", sid]);
      if (again.state !== "running") throw new Error(`resume of a running sandbox answered ${again.state}`);
      return `stop → stopped; resume → ${said} → running in ${Date.now() - t0} ms; work folder and HOME intact; resume of a running sandbox → running`;
    });

    await cat.check("no-auth-drift-after-resume", async () => {
      if (!sid) skip("needs_resumed_sandbox", "no resumed sandbox");
      needCap(ctx, "endpoint");
      const st = await p.ok(["status", "--", sid]);
      if (st.state !== "running") throw new Error(`status ${st.state} with the same credential`);
      const port = await probePort(ctx);
      let probe;
      try {
        probe = await startProbe(p, sid, port, { stateDir: ctx.stateDir });
      } catch (e) {
        if (e.noRuntime) skip("sandbox_has_no_probe_runtime", e.message);
        throw e;
      }
      const ep = await p.ok(["endpoint", "--", sid, "--port", String(port)]);
      ctx.secrets.addEndpoint(ep);
      let ok = null;
      for (let i = 0; i < 20 && ok?.status !== 200; i++) {
        ok = await httpGet(urlAt(ep.url, HEALTH_PATH), ep.headers ?? {});
        if (ok.status !== 200) await sleep(1000);
      }
      if (ok.status !== 200 || !ok.body.includes(probe.marker)) throw new Error(`the endpoint after resume: ${ok.status} ${ok.error ?? ""}`);
      return "after resume the same credential still works (status, exec, endpoint) and a fresh private endpoint reaches the sandbox";
    });

    await cat.check("kill-then-resume", async () => {
      if (!sid) skip("needs_resumed_sandbox", "no resumed sandbox");
      const k = await p.ok(["kill", "--", sid]);
      if (k.state !== "stopped") await waitStopped(p, sid);
      await resumeToRunning(p, sid);
      const r = await p.call(["exec", "--", sid, "sh", "-c", "echo alive"]);
      if (r.stdout.trim() !== "alive") throw new Error("the killed sandbox does not run after resume");
      return "kill → stopped; resume → running; exec works";
    });

    await cat.check("destroyed-resume-recreates", async () => {
      needLifecycle(ctx);
      needCap(ctx, "resume");
      const gone = (await box(ctx, "c4-gone")).id;
      await p.ok(["destroy", "--", gone]);
      const r = await p.call(["resume", "--", gone]);
      const code = p.errorCode(r);
      if (r.code === 0) throw new Error(`resume of a destroyed sandbox answered ${JSON.stringify(r.json).slice(0, 120)}`);
      if (!["not_found", "snapshot_expired"].includes(code)) throw new Error(`resume of a destroyed sandbox: ${code ?? `exit ${r.code}`}, not not_found / snapshot_expired`);
      // What the hub does next: a fresh sandbox at the same provider.
      const fresh = (await box(ctx, "c4-fresh")).id;
      const ok = await p.call(["exec", "--", fresh, "sh", "-c", "echo fresh"]);
      await drop(ctx, fresh);
      if (ok.stdout.trim() !== "fresh") throw new Error("the fresh sandbox does not run");
      return `resume of a destroyed sandbox → ${code}; a fresh sandbox made and ran`;
    });

    await cat.check("snapshot-expired-recreates", async () => {
      needLifecycle(ctx);
      needCap(ctx, "resume");
      needField(ctx, "stop_action");
      needMock(ctx, "an expired snapshot");
      const old = (await box(ctx, "c4-expired")).id;
      await p.ok(["stop", "--", old]);
      ctx.mock.faults({ ...(ctx.opts.faults ?? {}), snapshot_expired: [old] });
      try {
        const r = await p.call(["resume", "--", old]);
        if (p.errorCode(r) !== "snapshot_expired") throw new Error(`resume after the snapshot went: ${p.errorCode(r) ?? `exit ${r.code}`}`);
      } finally {
        ctx.mock.faults(ctx.opts.faults ?? {});
      }
      await drop(ctx, old);
      const fresh = (await box(ctx, "c4-expired-fresh")).id;
      const ok = await p.call(["exec", "--", fresh, "sh", "-c", "echo fresh"]);
      await drop(ctx, fresh);
      if (ok.stdout.trim() !== "fresh") throw new Error("the fresh sandbox does not run");
      return "resume → snapshot_expired (fault injected); the old one destroyed, a fresh one made and ran";
    });

    await cat.check("hub-stop-wake", async () => {
      needHub(ctx);
      needField(ctx, "stop_action");
      needCap(ctx, "resume");
      const reg = await ctx.hub.registry();
      if (!reg.has("sandbox.stop") || !reg.has("sandbox.wake")) skip("needs_hub_command", "the hub has no sandbox.stop / sandbox.wake");
      const target = (await box(ctx, "c4-hub")).id;
      try {
        const s = await ctx.hub.cmd("sandbox.stop", { provider: ctx.hubProvider.id, sandbox: target });
        if (!s.ok) throw new Error(`sandbox.stop: ${JSON.stringify(s).slice(0, 300)}`);
        await waitStopped(p, target);
        const w = await ctx.hub.cmd("sandbox.wake", { provider: ctx.hubProvider.id, sandbox: target });
        if (!w.ok) throw new Error(`sandbox.wake: ${JSON.stringify(w).slice(0, 300)}`);
        await waitRunning(p, target);
        return "the hub's sandbox.stop → stopped at the provider; sandbox.wake → running";
      } finally {
        await drop(ctx, target);
      }
    });
  } finally {
    await drop(ctx, sid);
  }
}
