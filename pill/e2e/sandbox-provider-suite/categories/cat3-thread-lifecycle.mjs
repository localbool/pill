// Category 3: a full cloud thread's sandbox. Plugin-direct: a base-tier
// sandbox (never a size or a GPU), a server bootstrapped in it on its own
// (the probe server standing in for `pill-node sandbox-server`), its private
// endpoint dialed the way the hub dials it (the URL's key and the v1.2
// `endpoint.headers` both sent), HTTP and a streaming WebSocket through it,
// and file I/O. On the test hub: a real thread placed on the provider
// (`thread.set_target sandbox:<id>`), its turn run by pill-node
// sandbox-server inside the sandbox; then, with `--cat3-harness scripted`
// (the bundled mock's default) or `live`, a thread on a harness that
// streams, takes a mid-turn steer, calls Pill MCP from the sandbox and hands
// a branch back through the hub's credential-free `branch_push`
// (cat3-hub-harness.mjs). With the mock, the hub-level checks run against
// its TLS edge (the run's own test CA): the hub dials https:// alone.

import { randomBytes } from "node:crypto";
import { freePort } from "../../lib/sandbox.mjs";
import { sha256 } from "../lib/jobproto.mjs";
import { HEALTH_PATH, httpGet, openWs, startProbe, urlAt } from "../lib/probe.mjs";
import { skip } from "../lib/scorecard.mjs";
import { sleep } from "../../lib/proc.mjs";
import { box, drop, mockCalls, needCap, needHub, needLifecycle, noteHubSandboxes } from "./common.mjs";
import * as hubHarness from "./cat3-hub-harness.mjs";

export const id = 3;

/** The port the hub dials pill-node sandbox-server on (config.rs `sandbox_port`): a provider that declares its tunnels at create (Modal) only reaches that one. */
export const HUB_SANDBOX_PORT = 41932;

/** The port a probe listens on in the sandbox: the hub's own, live; a free one when the mock's "sandboxes" share this machine. */
export async function probePort(ctx) {
  return ctx.mock ? await freePort() : HUB_SANDBOX_PORT;
}

export async function run(ctx, cat) {
  const p = ctx.plugin;
  let sid = null;
  let ep = null;
  let probe = null;
  let port = null;
  // The mock's faults while the hub's threads run: its TLS edge and the scripted agent in its base (category 3's
  // harness), over whatever the run asked for. Plugin-direct checks keep the run's own.
  const runFaults = ctx.opts.faults ?? {};
  const hubFaults = { ...runFaults, ...(ctx.cat3?.faults ?? {}) };
  try {
    await cat.check("base-tier-provision", async () => {
      needLifecycle(ctx);
      const made = await box(ctx, "c3-thread");
      sid = made.id;
      if (ctx.mock) {
        const create = mockCalls(ctx.mock).filter((c) => c.cmd === "create" && c.args.includes(ctx.tag("c3-thread")));
        if (!create.length) throw new Error("no create seen");
        const sized = create.some((c) => c.args.some((a) => ["--size", "--vcpu", "--ram_gb", "--gpu"].includes(a)));
        if (sized) throw new Error("a thread sandbox was sized: threads stay on the base default tier");
      }
      const res = p.resources();
      let tier = "the provider's default";
      if (p.fields().live_sandboxes && res?.default_vcpu) {
        const { items } = await p.follow(["list"], "sandboxes");
        const it = items.find((s) => s.id === sid);
        if (it?.vcpu && it.vcpu > res.default_vcpu) throw new Error(`the base-tier sandbox has ${it.vcpu} vCPU, past the default ${res.default_vcpu}`);
        if (it?.vcpu) tier = `${it.vcpu} vCPU / ${it.mem_gb ?? "?"} GB (default ${res.default_vcpu} / ${res.default_ram_gb ?? "?"})`;
      }
      return `sandbox ${sid} on ${tier}; create carried no size, vcpu, ram_gb or gpu`;
    });

    await cat.check("server-bootstrap", async () => {
      needLifecycle(ctx);
      needCap(ctx, "endpoint");
      if (!sid) throw new Error("no sandbox (base-tier-provision failed)");
      port = await probePort(ctx);
      try {
        probe = await startProbe(p, sid, port, { stateDir: ctx.stateDir });
      } catch (e) {
        if (e.noRuntime) skip("sandbox_has_no_probe_runtime", e.message);
        throw e;
      }
      return `probe server (${probe.runtime}) started on its own (setsid) on the sandbox's ${probe.host}:${port}`;
    });

    await cat.check("private-endpoint-dial", async () => {
      if (!probe) skip("needs_server_bootstrap", "the server did not start");
      ep = await p.ok(["endpoint", "--", sid, "--port", String(port)]);
      ctx.secrets.addEndpoint(ep);
      if (typeof ep.url !== "string" || !/^https:\/\//.test(ep.url) && !(ctx.mock && /^http:\/\/127\.0\.0\.1:/.test(ep.url))) throw new Error("the endpoint is not an https:// URL");
      if (ep.public !== false) throw new Error(`a private endpoint answered public: ${ep.public}`);
      if (ep.port !== port) throw new Error(`the answer's port ${ep.port} is not ${port}`);
      const headers = ep.headers ?? {};
      const forbidden = Object.keys(headers).filter((h) => /^(x-pill-sandbox-secret|host|upgrade|connection|sec-websocket-.*|content-length|transfer-encoding)$/i.test(h));
      if (forbidden.length) throw new Error(`endpoint.headers names headers a hub never lets a plugin set: ${forbidden.join(", ")}`);
      let ok = null;
      for (let i = 0; i < 20 && ok?.status !== 200; i++) {
        ok = await httpGet(urlAt(ep.url, HEALTH_PATH), headers);
        if (ok.status !== 200) await sleep(1000);
      }
      if (ok.status !== 200 || !ok.body.includes(probe.marker)) throw new Error(`GET ${HEALTH_PATH} through the endpoint: ${ok.status} ${ok.error ?? ""}`);
      const again = await p.ok(["endpoint", "--", sid, "--port", String(port)]);
      ctx.secrets.addEndpoint(again);
      if (again.url !== ep.url) throw new Error("calling endpoint again for the same port gave another URL");
      const modes = [new URL(ep.url).searchParams.has("_token") ? "URL key" : null, Object.keys(headers).length ? `v1.2 headers (${Object.keys(headers).length})` : null].filter(Boolean);
      return `private endpoint (${modes.join(" + ") || "no key in URL or headers"}); ${HEALTH_PATH} 200 through it; the same URL again for the same port`;
    });

    await cat.check("endpoint-auth-enforced", async () => {
      if (!ep) skip("needs_endpoint", "no private endpoint");
      const u = new URL(ep.url);
      const said = [];
      if (Object.keys(ep.headers ?? {}).length) {
        const noHeaders = await httpGet(urlAt(ep.url, HEALTH_PATH), {});
        if (noHeaders.status === 200 && noHeaders.body.includes(probe.marker)) throw new Error("the endpoint answered without its v1.2 headers: they protect nothing");
        said.push(`without headers → ${noHeaders.status || noHeaders.error}`);
      }
      if (u.searchParams.has("_token")) {
        const bare = `${u.protocol}//${u.host}${HEALTH_PATH}`;
        const noKey = await httpGet(bare, ep.headers ?? {});
        if (noKey.status === 200 && noKey.body.includes(probe.marker)) throw new Error("the endpoint answered without its URL key");
        said.push(`without the URL key → ${noKey.status || noKey.error}`);
      }
      if (!said.length) skip("no_endpoint_key", "the private endpoint carries neither a URL key nor headers: the provider guards it some other way");
      return said.join("; ");
    });

    await cat.check("websocket-streaming", async () => {
      if (!ep) skip("needs_endpoint", "no private endpoint");
      const ws = await openWs(urlAt(ep.url, "/ws"), ep.headers ?? {});
      try {
        const n = 25;
        for (let i = 0; i < n; i++) ws.send(`piece ${i}`);
        for (let i = 0; i < n; i++) {
          const got = await ws.next();
          if (got !== `piece ${i}`) throw new Error(`frame ${i} came back as ${JSON.stringify(got)}`);
        }
        const big = randomBytes(96 * 1024).toString("hex");
        ws.send(big);
        if ((await ws.next(30_000)) !== big) throw new Error("a 192 KiB frame came back changed");
        return `WebSocket at /ws through the endpoint: ${n} frames streamed back in order, one 192 KiB frame intact`;
      } finally {
        ws.close();
      }
    });

    await cat.check("file-io", async () => {
      needLifecycle(ctx);
      if (!sid) throw new Error("no sandbox");
      const data = randomBytes(512 * 1024);
      const put = await p.call(["exec", "--", sid, "sh", "-c", "mkdir -p io && cat > io/blob.bin"], { stdin: data, timeoutMs: 120_000 });
      if (put.code !== 0) throw new Error(`write: exit ${put.code}`);
      const get = await p.call(["exec", "--", sid, "cat", "io/blob.bin"], { timeoutMs: 120_000 });
      if (sha256(get.stdoutBytes) !== sha256(data)) throw new Error("the file read back is not the one written");
      return "512 KiB written over exec stdin and read back byte for byte";
    });

    await cat.check("git-round-trip-in-sandbox", async () => {
      // What a thread's git handoff needs inside its sandbox, with no model: a repository, a commit, a push to
      // a remote and a clone back. (The hub's own credential-free clone + branch_push is the live-harness pass.)
      needLifecycle(ctx);
      if (!sid) throw new Error("no sandbox");
      const has = await p.call(["exec", "--", sid, "sh", "-c", "command -v git >/dev/null 2>&1 && echo git || true"]);
      if (!has.stdout.includes("git")) skip("sandbox_has_no_git", "the provider's base has no git");
      const script = [
        "set -e",
        "rm -rf .pill-e2e-git && mkdir -p .pill-e2e-git && cd .pill-e2e-git",
        "export GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0",
        "git init -q --bare remote.git",
        "git init -q work && cd work",
        "git config user.name pill-e2e && git config user.email pill-e2e@example.invalid",
        "git checkout -q -b pill-e2e-branch",
        "printf 'hello from %s\\n' \"$1\" > note.txt && git add note.txt && git commit -q -m 'pill-e2e commit'",
        "git push -q ../remote.git pill-e2e-branch",
        "cd .. && git clone -q --branch pill-e2e-branch remote.git copy",
        "cat copy/note.txt; git -C copy rev-parse HEAD; git -C work rev-parse HEAD",
      ].join("\n");
      const r = await p.call(["exec", "--", sid, "sh", "-c", script, "pill", ctx.prefix], { timeoutMs: 120_000 });
      const [note, a, b] = r.stdout.trim().split("\n");
      if (r.code !== 0) throw new Error(`git in the sandbox: exit ${r.code}: ${r.stderr.slice(-300)}`);
      if (note !== `hello from ${ctx.prefix}` || !a || a !== b) throw new Error(`the pushed branch did not clone back whole: ${r.stdout.slice(0, 200)}`);
      return `git init → commit → push to a bare remote → clone back: branch pill-e2e-branch at ${a.slice(0, 12)} on both sides`;
    });

    await cat.check("hub-thread-turn-in-sandbox", async () => {
      needHub(ctx, { node: true });
      needCap(ctx, "endpoint");
      needCap(ctx, "resume");
      if (!ctx.hub.sp0b?.present && Object.keys(ep?.headers ?? {}).length && !ctx.mock) skip("pending_sp0b", "the plugin's private endpoint needs its v1.2 headers, which this hub does not send yet (Wave SP-0b)");
      const reg = await ctx.hub.registry();
      if (!reg.has("thread.set_target")) skip("needs_hub_command", "the hub has no thread.set_target");
      if (!ctx.hub.sandboxNode?.path) skip("sandbox_node_bin_too_large", ctx.hub.sandboxNode?.why ?? "no pill-node for the hub to put into a sandbox");
      const { thread } = await ctx.hub.threadWithMachine("c3 cloud thread", { prefix: ctx.prefix });
      // A sandbox server runs a harness only where its settings reach Pill (`{address}`, sandbox_server.rs
      // `sandbox_refusal`): with the mock's TLS edge the turn gets that far, so the stand-in is given one.
      if (hubFaults.endpoint_tls) {
        const hs = await ctx.hub.cmd("harness.set", { harness: "mock", settings: { "env.PILL_E2E_GATEWAY": "{address}/v1" } });
        if (!hs.ok) throw new Error(`harness.set mock: ${JSON.stringify(hs).slice(0, 300)}`);
      }
      const set = await ctx.hub.cmd("thread.set_target", { thread, target: `sandbox:${ctx.hubProvider.id}` });
      if (!set.ok) throw new Error(`thread.set_target: ${JSON.stringify(set).slice(0, 300)}`);
      // A hub before SP-0b dials with the URL's key alone: the mock's edge asks for no header then.
      const urlOnly = ctx.mock && !ctx.hub.sp0b?.present;
      if (ctx.mock) ctx.mock.faults({ ...hubFaults, ...(urlOnly ? { endpoint_auth: "url" } : {}) });
      let turn;
      const since = Date.now();
      try {
        // The turn's pieces, or the hub's own word that the turn failed (seen at once, not after the wait).
        const failed = (async () => {
          for (let i = 0; i < 180; i++) {
            await sleep(1000);
            const row = (await ctx.hub.rows("thread").catch(() => [])).find((r) => r.id === thread);
            if (row?.last_turn?.how === "failed" && row.last_turn.at >= since) {
              const e = new Error(`the hub failed the turn: ${row.last_turn.reason ?? "no reason given"}`);
              e.hubReason = String(row.last_turn.reason ?? "");
              throw e;
            }
            if (turn) return;
          }
        })();
        turn = await Promise.race([ctx.hub.turn(thread, "Say hello from the cloud sandbox.", 180_000), failed.then(() => new Promise(() => {}))]);
      } catch (e) {
        // The hub dials a thread's sandbox only at an https:// endpoint (sandboxes.rs); the bundled mock serves
        // loopback http. Everything up to that dial ran (sandbox made, pill-node put in, endpoint asked):
        // the turn itself is checked against a real provider.
        if (ctx.mock && !hubFaults.endpoint_tls && /https:\/\/ address/.test(e.hubReason ?? e.message)) {
          const asked = mockCalls(ctx.mock).filter((c) => c.at >= since).map((c) => c.cmd);
          skip("mock_endpoint_not_https", `the hub provisioned the sandbox and asked its endpoint (${[...new Set(asked)].join(", ")}), then refused the mock's loopback http:// endpoint as it must: its thread dial takes https:// only; checked live`);
        }
        // Say why: the thread as the hub keeps it, what the provider was asked, and the hub's last words.
        const row = (await ctx.hub.rows("thread").catch(() => [])).find((r) => r.id === thread) ?? {};
        const pick = Object.fromEntries(Object.entries(row).filter(([k]) => /state|status|error|reason|outcome|sandbox|target|place|start|said|last/i.test(k)));
        const asked = ctx.mock ? mockCalls(ctx.mock).filter((c) => c.at >= since).map((c) => (c.cmd === "exec" ? `exec ${String(c.args[c.args.indexOf("--") + 2] ?? "").slice(0, 12)}` : c.cmd)) : [];
        const hubSaid = String(ctx.hub.raw?.proc?.stderr ?? "").split("\n").filter((l) => /sandbox|thr_|endpoint|bootstrap|dial|error|refus/i.test(l)).slice(-12).join(" | ");
        throw new Error(`${e.message}; thread ${JSON.stringify(pick).slice(0, 600)}; provider asked [${asked.slice(0, 40).join(", ")}]; hub: ${hubSaid.slice(-1500)}`);
      } finally {
        if (ctx.mock) ctx.mock.faults(runFaults);
      }
      // The sandbox the hub made for it, at the provider.
      let made = null;
      if (p.fields().live_sandboxes) {
        const { items } = await p.follow(["list"], "sandboxes");
        made = items.find((s) => s.thread === thread) ?? null;
      }
      ctx.hubThreadSandbox = { thread, sandbox: made?.id ?? null };
      if (made?.id) ctx.ledger.noteHubMade(made.id);
      return `thread ${thread} placed on sandbox:${ctx.hubProvider.id}; its turn ran in ${turn.ms} ms (${turn.entries} pieces)${made ? `, in sandbox ${made.id} at the provider` : ""}`;
    });

    // The harness's own thread: streaming, a mid-turn steer, Pill MCP and branch_push, through the hub.
    if (ctx.mock) ctx.mock.faults(hubFaults);
    try {
      await hubHarness.run(ctx, cat);
    } finally {
      if (ctx.mock) ctx.mock.faults(runFaults);
    }
  } finally {
    // The sandboxes the hub made for this category's threads, noted while this hub runs: a check that failed
    // before its thread's sandbox was looked up, then a hub restart (category 7), must not hide it from the sweep.
    await noteHubSandboxes(ctx);
    await drop(ctx, sid);
  }
}
