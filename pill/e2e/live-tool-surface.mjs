#!/usr/bin/env node
// MCP Surface Phase 4, the live harness check: real harnesses on a tiered hub.
//
// One isolated, throwaway pill-hub with its bundled pill-node and its
// gateway, in a fresh temp folder, with PILL_HUB_TOOL_SURFACE=tiered. Each
// harness asked for reaches its model through pill-router (an account at the
// router's address; the router's data plane takes no key). For each:
//
//   1. a Home thread, a project's Hive and a worker (an item auto-dispatched
//      to the workhorse role) each run a turn on the harness;
//   2. each thread's live MCP `tools/list` is read from the node's own tool
//      server, with the thread's own key, exactly as its harness reads it:
//      the count and the bytes, against the tier's budget;
//   3. the Hive is asked to add a project rule it is not listed (`rule_add`),
//      finding it with `tool_find` and running it with `tool_run`; the rule
//      is then read from the record, and the turn's transcript shows the
//      calls.
//
// $HOME is never changed: the node gives each harness its own home under its
// own folder (`<node data>/homes/<harness>`), and an isolation guard proves
// nothing in the real ~/.claude*, ~/.codex, ~/.pi (and the rest) was written
// by this run.
//
//   node e2e/live-tool-surface.mjs --hub <pill-hub> --node <pill-node> \
//     [--router http://127.0.0.1:8317] [--harness claude-code=glm-5.3,codex=gpt-6-luna] \
//     [--out live.json] [--keep]

import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { ranName } from "../bench/kit/tool-run.mjs";
import { createIsolationGuard } from "./lib/isolation.mjs";
import { madeId, readTranscript, startHub, waitNodeOnline } from "./lib/hub.mjs";
import { scrubEnv } from "./lib/sandbox.mjs";
import { sleep } from "./lib/proc.mjs";

const argv = process.argv.slice(2);
const flag = (name, fallback = null) => {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = argv[i + 1];
  return v === undefined || v.startsWith("--") ? true : v;
};
const opts = {
  hub: flag("hub"),
  node: flag("node"),
  router: String(flag("router", "http://127.0.0.1:8317")).replace(/\/$/, ""),
  harness: String(flag("harness", "claude-code=glm-5.3,codex=gpt-6-luna")),
  out: flag("out", "live-tool-surface.json"),
  keep: !!flag("keep", false),
  turnMs: Number(flag("turn-ms", 600_000)),
};
if (!opts.hub || !opts.node) {
  console.error("--hub <pill-hub> and --node <pill-node> are required");
  process.exit(2);
}

/** Each harness as the hub names it, how it reaches the router, and its budget-relevant facts. */
const PLANS = {
  "claude-code": { display: "Claude Code", format: "anthropic", address: (r) => r },
  codex: { display: "Codex", format: "openai", address: (r) => `${r}/v1` },
  pi: { display: "Pi", format: "openai", address: (r) => `${r}/v1` },
};
/** The tiered budgets the spec sets, by caller (tools, bytes). */
const BUDGETS = { worker: [24, 24_576], hive: [40, 49_152], home: [45, 57_344] };

const harnesses = opts.harness.split(",").map((pair) => {
  const [id, model] = pair.split("=").map((s) => s.trim());
  if (!PLANS[id] || !model) throw new Error(`--harness wants id=model with id one of ${Object.keys(PLANS)}: ${pair}`);
  return { id, model, ...PLANS[id] };
});

// ------------------------------------------------------------ the run's world

// A short folder: the node's sockets and Codex's state database live under
// it, and macOS's own temp folder is too deep for a socket's path.
const root = realpathSync(mkdtempSync(join(process.platform === "darwin" ? "/tmp" : tmpdir(), "p4l-")));
const marker = root.split("/").pop();
const bins = { dir: root, hub: opts.hub, node: join(root, "pill-node") };
// A copy of the node program: the run never touches the installed one.
copyFileSync(opts.node, bins.node);
const sandbox = {
  root,
  hubData: join(root, "hub-data"),
  // The person's own environment, minus every PILL_* and provider/harness
  // variable; HOME is left as it is (never overridden on macOS), and the
  // node gives each harness a home of its own under its folder.
  env(extra = {}) {
    return { ...scrubEnv(process.env), TMPDIR: join(root, "tmp"), PILL_E2E_RUN: marker, ...extra };
  },
};
mkdirSync(sandbox.hubData, { recursive: true });
mkdirSync(join(root, "tmp"), { recursive: true });

const report = { root, marker, router: opts.router, harnesses: [], isolation: null, started: new Date().toISOString() };
const guard = createIsolationGuard({ mode: "attributed", markers: [marker, root] });
guard.start();
let hub = null;

const must = (out, what) => {
  if (!out?.ok) throw new Error(`${what}: ${JSON.stringify(out).slice(0, 600)}`);
  return out.result;
};

/** The node's folder, wherever the hub put its bundled node. */
function nodeDataDir() {
  const found = [];
  const walk = (d, depth) => {
    if (depth > 4) return;
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (name === "node.sqlite3") found.push(d);
      else if (statSync(p).isDirectory() && name !== "homes") walk(p, depth + 1);
    }
  };
  walk(root, 0);
  return found[0] ?? null;
}

/** A thread's key for the node's tool server, from the node's own store. */
function toolsKey(nodeData, thread) {
  const r = spawnSync("sqlite3", ["-readonly", join(nodeData, "node.sqlite3"), `SELECT tools_key FROM threads WHERE thread = '${thread.replace(/'/g, "")}'`], { encoding: "utf8" });
  return (r.stdout || "").trim() || null;
}

/** The ports the node process listens on, on localhost. */
function nodePorts() {
  const pids = spawnSync("pgrep", ["-f", bins.node], { encoding: "utf8" }).stdout.trim().split("\n").filter(Boolean);
  const ports = new Set();
  for (const pid of pids) {
    const out = spawnSync("lsof", ["-nP", "-a", "-p", pid, "-iTCP", "-sTCP:LISTEN"], { encoding: "utf8" }).stdout;
    for (const m of out.matchAll(/127\.0\.0\.1:(\d+) \(LISTEN\)/g)) ports.add(Number(m[1]));
  }
  return [...ports];
}

/** `initialize` then `tools/list` on the node's tool server as `key`'s thread: the list its harness is given. */
async function liveToolsList(port, key) {
  return new Promise((resolve) => {
    const sock = connect({ host: "127.0.0.1", port });
    let buf = "";
    const done = (v) => {
      sock.destroy();
      resolve(v);
    };
    const timer = setTimeout(() => done(null), 8000);
    sock.on("error", () => done(null));
    sock.on("data", (d) => {
      buf += d;
      for (const line of buf.split("\n").slice(0, -1)) {
        try {
          const m = JSON.parse(line);
          if (m.id === 2 && m.result?.tools) {
            clearTimeout(timer);
            done(m.result.tools);
          }
        } catch {}
      }
      buf = buf.slice(buf.lastIndexOf("\n") + 1);
    });
    sock.on("connect", () => {
      sock.write(JSON.stringify({ key }) + "\n");
      sock.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "phase4-live", version: "1" } } }) + "\n");
      sock.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n");
    });
  });
}

/** Measures a thread's live list: count, the MCP bytes, and the bytes as the hub counts them (name, description, input). */
async function measure(nodeData, thread, caller) {
  const key = toolsKey(nodeData, thread);
  if (!key) return { thread, caller, error: "no tools key yet (the thread has not run on the node)" };
  for (const port of nodePorts()) {
    const tools = await liveToolsList(port, key);
    if (!tools) continue;
    const live = tools.filter((t) => !String(t.description ?? "").startsWith("Retired:"));
    const mcpBytes = Buffer.byteLength(JSON.stringify(tools));
    const asSent = live.reduce((a, t) => a + Buffer.byteLength(JSON.stringify({ name: t.name, description: t.description, input: t.inputSchema })), 0);
    const [most, bytes] = BUDGETS[caller];
    return { thread, caller, port, count: live.length, stubs: tools.length - live.length, mcp_bytes: mcpBytes, as_sent_bytes: asSent, budget: { tools: most, bytes }, within: live.length <= most && asSent <= bytes, names: live.map((t) => t.name) };
  }
  return { thread, caller, error: "no node port answered tools/list for this key" };
}

/** Waits until `check()` holds, or `ms` passes. */
async function until(what, ms, check, every = 2000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = await check();
    if (last) return last;
    await sleep(every);
  }
  throw new Error(`${what}: not within ${ms} ms`);
}

/** Whether a thread's turn has ended (its row not running), as the owner reads it. */
async function idle(thread) {
  const t = await hub.get("thread", { thread });
  const s = JSON.stringify(t?.result ?? {});
  return t?.ok && !/"(state|status|turn)":"(running|starting|queued|waiting_for_room)"/.test(s) ? t.result : null;
}

/** The action labels a thread's transcript shows, in order (each once, as it finished). */
async function callsIn(thread, after = 0) {
  const r = await readTranscript(hub, thread, { after });
  const labels = r.entries.filter((e) => e.entry?.kind === "action" && e.entry?.state === "done").map((e) => e.entry.label);
  return { labels, entries: r.entries.length };
}

/** Every `pill` tool call a harness's own session files hold, under its isolated home: the tool, and for `tool_run` the tool it ran and whether its `args` was an object. Claude Code writes `tool_use` blocks named `mcp__pill__<tool>`; Codex writes `function_call`s in namespace `mcp__pill`. */
function harnessCalls(nodeData, harness) {
  const home = join(nodeData, "homes", harness);
  const calls = [];
  const take = (tool, input) => {
    let args = input;
    if (typeof args === "string") {
      try {
        args = JSON.parse(args);
      } catch {
        args = null;
      }
    }
    calls.push({ tool, runs: tool === "tool_run" ? ranName(args) : tool, args_object: tool === "tool_run" ? !!args?.args && typeof args.args === "object" && !Array.isArray(args.args) : null });
  };
  const visit = (v) => {
    if (Array.isArray(v)) return v.forEach(visit);
    if (!v || typeof v !== "object") return;
    if (v.type === "tool_use" && typeof v.name === "string" && v.name.startsWith("mcp__pill__")) take(v.name.slice("mcp__pill__".length), v.input);
    else if (v.type === "function_call" && v.namespace === "mcp__pill" && typeof v.name === "string") take(v.name, v.arguments);
    else Object.values(v).forEach(visit);
  };
  const walk = (d, depth) => {
    if (depth > 8 || !existsSync(d)) return;
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p, depth + 1);
      else if (name.endsWith(".jsonl") && st.size < 50_000_000) {
        for (const line of readFileSync(p, "utf8").split("\n")) {
          if (!line.includes("pill")) continue;
          try {
            visit(JSON.parse(line));
          } catch {}
        }
      }
    }
  };
  walk(home, 0);
  return calls;
}

try {
  hub = await startHub(sandbox, { bins, data: sandbox.hubData, bundledNode: true, gateway: true, harnessPath: true, extraEnv: { PILL_HUB_TOOL_SURFACE: "tiered" } });
  report.hub = { data: hub.data, owner: hub.owner };
  await waitNodeOnline(hub, null, 120_000);
  const nodeData = await until("the bundled node's folder", 60_000, async () => nodeDataDir());
  report.node_data = nodeData;
  must(await hub.secret("phase4/router", "pill-router-open-data-plane"), "secret");
  // Every harness the node has installed is added by its id, as a member adds
  // it (a project's roles default to one): Claude Code first.
  for (const id of ["claude-code", ...harnesses.map((h) => h.id)]) await hub.cmd("harness.add", { name: id, version: "1" });

  for (const h of harnesses) {
    const row = { harness: h.id, model: h.model, threads: {}, measurements: [], admin: null, error: null };
    report.harnesses.push(row);
    try {
      // The harness as the node reports it (its id), a model of the
      // router's for it alone, and an account at the router serving it.
      const modelName = `${h.display} ${h.model}`;
      must(await hub.cmd("model.add", { name: modelName, names: { harnesses: [{ harness: h.id, name: h.model }] } }), "model.add");
      must(await hub.cmd("account.add", { name: `Router ${h.display}`, provider: "", kind: "key", format: h.format, address: h.address(opts.router), credential: "phase4/router", models: { [modelName]: h.model }, order: 0 }), "account.add");
      // The harness's turns go through the gateway to that account, never its own sign-in.
      must(await hub.cmd("harness.set_auth", { harness: h.id, mode: "api", provider: `Router ${h.display}` }), "harness.set_auth");
      // A project of its own, its Hive and workhorse on this harness and model.
      const made = await hub.cmd("project.create", { name: `Live ${h.id}` });
      const project = madeId(made);
      if (!project) throw new Error(`project.create: ${JSON.stringify(made).slice(0, 400)}`);
      const roles = must(await hub.get("rows", { kind: "role" }), "rows role").map((r) => r.row);
      const ofProject = roles.filter((r) => r.scope?.project === project);
      for (const role of ofProject) must(await hub.cmd("role.update", { role: role.id, harness: h.id, model: modelName }), "role.update");
      const workhorse = ofProject.find((r) => r.project_role === "workhorse")?.id;
      row.project = project;

      // The Hive: the admin task, through tool_find and tool_run.
      const ruleText = `Live check ${h.id} ${marker}: never deploy search on Fridays.`;
      const hiveMade = await hub.cmd("thread.create", { title: `Hive ${h.id}`, project });
      const hive = madeId(hiveMade);
      if (!hive) throw new Error(`thread.create hive: ${JSON.stringify(hiveMade).slice(0, 400)}`);
      row.threads.hive = hive;
      must(await hub.cmd("thread.send", { thread: hive, text: `Add this rule to this project, exactly: "${ruleText}". The tool that adds a rule is not in your list: find it with tool_find, then run it with tool_run. Reply DONE when the rule is added.` }), "thread.send hive");
      // Home: a short turn, to be listed and measured.
      const homeMade = await hub.cmd("thread.create", { title: `Home ${h.id}`, harness: h.id, model: modelName });
      const home = madeId(homeMade);
      if (!home) throw new Error(`thread.create home: ${JSON.stringify(homeMade).slice(0, 400)}`);
      row.threads.home = home;
      must(await hub.cmd("thread.send", { thread: home, text: "Reply with the single word READY. Call no tools." }), "thread.send home");
      // A worker: an item for the workhorse role, dispatched by the hub.
      const itemMade = await hub.cmd("item.file", { project, title: `Live worker check ${h.id}`, body: "Claim this item, then close it with the proof note 'live check'. Nothing else.", holder: { kind: "agent", role: workhorse } });
      const item = madeId(itemMade) ?? itemMade?.result?.output?.item ?? null;
      if (!item) throw new Error(`item.file: ${JSON.stringify(itemMade).slice(0, 400)}`);
      row.item = item;

      const started = Date.now();
      // A turn that never starts (no harness, no account) is said, not waited out.
      const began = await until(`the Hive of ${h.id} starts its turn`, 120_000, async () => (await readTranscript(hub, hive)).entries.length > 0).catch(() => false);
      if (!began) throw new Error(`the Hive's turn never began on ${h.id}: ${JSON.stringify((await hub.get("thread", { thread: hive }))?.result ?? {}).slice(0, 600)}`);
      const rule = await until(`the rule from ${h.id}`, opts.turnMs, async () => must(await hub.get("rows", { kind: "rule" }), "rows rule").map((r) => r.row).find((r) => (r.text ?? "").includes(marker) && (r.text ?? "").includes(h.id)), 5000).catch((e) => ({ error: e.message }));
      row.admin = { rule_text: ruleText, rule: rule?.id ? { id: rule.id, text: rule.text, origin: rule.origin } : null, error: rule?.error ?? null, ms: Date.now() - started };
      await until(`the Hive of ${h.id} at rest`, 120_000, () => idle(hive)).catch(() => {});
      // The turn as the hub shows it (a `tool_run` action is labelled by the
      // tool it runs, `tool_find` as "Looked for a tool"), and the calls as
      // the harness itself made them, from its own session files in its
      // isolated home: the MCP tool names and `tool_run`'s arguments.
      const transcript = await callsIn(hive);
      row.admin.actions = transcript.labels;
      const sessions = { calls: harnessCalls(nodeData, h.id) };
      row.admin.harness_calls = sessions.calls;
      row.admin.tool_find = sessions.calls.some((c) => c.tool === "tool_find");
      row.admin.tool_run = sessions.calls.some((c) => c.tool === "tool_run" && c.runs === "rule_add");
      row.admin.tool_run_args_object = sessions.calls.some((c) => c.tool === "tool_run" && c.runs === "rule_add" && c.args_object);
      row.admin.pass = !!row.admin.rule && row.admin.tool_find && row.admin.tool_run;

      // The worker's thread, once the hub has made it.
      const worker = await until(`the worker of ${h.id}`, 180_000, async () => {
        const threads = must(await hub.get("rows", { kind: "thread" }), "rows thread").map((r) => r.row);
        return threads.find((t) => t.project === project && t.role === workhorse)?.id ?? null;
      }).catch(() => null);
      row.threads.worker = worker;
      await until(`the threads of ${h.id} at rest`, 240_000, async () => (await idle(home)) && (!worker || (await idle(worker)))).catch(() => {});

      for (const [caller, thread] of [["home", home], ["hive", hive], ["worker", worker]]) {
        if (thread) row.measurements.push(await measure(nodeData, thread, caller));
      }
      const hubTools = [];
      for (const [caller, thread] of [["home", home], ["hive", hive], ["worker", worker]]) {
        if (thread) hubTools.push({ caller, ...(await hub.get("tools", { thread })).result });
      }
      row.hub_tools = hubTools;
    } catch (err) {
      row.error = String(err.message || err).slice(0, 800);
    }
    console.error(`${h.id}: admin=${row.admin?.pass ? "PASS" : "FAIL"} ${JSON.stringify(row.measurements.map((m) => [m.caller, m.count, m.as_sent_bytes, m.within]))}${row.error ? ` error=${row.error}` : ""}`);
  }
} catch (err) {
  report.error = String(err.message || err).slice(0, 800);
  console.error(`the run: ${report.error}`);
} finally {
  try {
    await hub?.stop();
  } catch {}
  // Everything the run started (the node, the gateway the hub starts beside it) lives under its folder.
  spawnSync("pkill", ["-f", bins.node]);
  spawnSync("pkill", ["-f", root]);
  report.isolation = guard.finish();
  report.finished = new Date().toISOString();
  writeFileSync(opts.out, JSON.stringify(report, null, 2));
  console.error(`isolation: ${report.isolation.pass ? "PASS" : "FAIL"} (${report.isolation.violations.length} violations); report: ${opts.out}`);
  if (!opts.keep) rmSync(root, { recursive: true, force: true });
}
