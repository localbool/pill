#!/usr/bin/env node
// A scripted ACP agent: category 3's harness for a hub thread in a cloud
// sandbox, with no model and no spend. It speaks the Agent Client Protocol
// on stdio as a native ACP server does (`initialize`, `session/new`,
// `session/prompt` streaming `session/update`s, `session/cancel`), and does
// exactly what each prompt's marker says, deterministically:
//
//   pill-e2e:hello:<nonce>           streams `scripted hello <nonce>` in pieces, then ends the turn
//   pill-e2e:hold:<token>            streams `holding <token> <i>` until a cancel comes (a mid-turn
//                                    steer: the engine cancels, then prompts with the steer), then
//                                    settles `cancelled`; ends on its own after HOLD_MOST_MS
//   pill-e2e:steer:<token>           answers `steer-ack <token> after hold <held> (hold cancelled|timed out)`
//   pill-e2e:mcp:<nonce>             starts the Pill tool server `session/new` gave it, lists its tools
//                                    and reads the wiki page `pill-e2e-<nonce>` (`wiki_read`, read-only),
//                                    then says what came back (the page holds an answer only the hub knows)
//   pill-e2e:git:<slug>:<nonce>      in the thread's checkout: a commit of `pill-e2e-<nonce>.txt` on a
//                                    branch `pill-e2e-<nonce>`, handed to the hub (`branch_publish`) and
//                                    pushed by it to origin's `wip/<slug>` (`branch_push`, the hub's key:
//                                    the sandbox has none); says the commit and each answer, and audits
//                                    its own environment and HOME for keys first
//
// Every line it says about itself starts with the marker's word (`hello`,
// `steer-ack`, `mcp-ok` / `mcp-fail`, `git-ok` / `git-fail`, `cred-audit`) so
// the suite reads the outcome from the thread's transcript. It never prints a
// value of its environment, only names. Installed in a sandbox's base as the
// `devin` program (a native ACP harness the node runs as `devin acp`).

import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, sep } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

const HOLD_MOST_MS = Number(process.env.PILL_E2E_HOLD_MOST_MS || 120_000);
const HOLD_EVERY_MS = 150;
const MCP_WAIT_MS = 60_000;

const state = { session: null, cwd: process.cwd(), mcp: [], held: null, heldEnd: null, cancelled: false, inFlight: null };

const emit = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`);
const answer = (id, result) => emit({ jsonrpc: "2.0", id, result });
const failure = (id, code, message) => emit({ jsonrpc: "2.0", id, error: { code, message } });
const update = (body) => emit({ jsonrpc: "2.0", method: "session/update", params: { sessionId: state.session, update: body } });
const say = (text) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Every name in this process's environment that looks like it carries a key (never a value). */
export function credentialNames(env = process.env) {
  const re = /(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|ACCESS_?KEY|CREDENTIAL|PRIVATE_?KEY|AUTH)/i;
  // What the node and its harness are given on purpose for the thread's own tool server is no host key.
  const own = /^(PILL_TOOLS_KEY|PILL_E2E_[A-Z_]+)$/;
  return Object.keys(env).filter((k) => re.test(k) && !own.test(k)).sort();
}

/** Credential files a provider or forge could have left in HOME, and git's own credential settings. */
export function credentialFiles(home = homedir()) {
  const files = [".git-credentials", ".netrc", ".config/gh/hosts.yml", ".mock/credentials", ".aws/credentials", ".config/gcloud/credentials.db", ".docker/config.json"].filter((f) => existsSync(join(home, f)));
  const helpers = spawnSync("git", ["config", "--global", "--get-regexp", "^credential\\."], { encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  if (helpers.status === 0 && helpers.stdout.trim()) files.push("git config credential.*");
  return files;
}

function promptText(params) {
  return (params?.prompt ?? [])
    .map((b) => (b?.type === "text" ? b.text : b?.type === "resource" ? (b.resource?.text ?? "") : ""))
    .join("\n");
}

const marker = (text) => {
  const m = /pill-e2e:(hello|hold|steer|mcp|git):([A-Za-z0-9._\/-]+)(?::([A-Za-z0-9._-]+))?/.exec(text);
  return m ? { kind: m[1], a: m[2], b: m[3] ?? null } : null;
};

// ---------------------------------------------------------------- the Pill tool server (MCP over stdio)

/** The Pill tool server `session/new` named: the first stdio server (the node lists its own first). */
function pillServer() {
  return state.mcp.find((s) => s?.command && /pill/i.test(s.name ?? "")) ?? state.mcp.find((s) => s?.command) ?? null;
}

/** A short MCP client: starts the server, initializes, and hands back `call(method, params)`. */
async function mcpOpen(server) {
  const env = { ...process.env };
  for (const kv of server.env ?? []) if (kv?.name) env[kv.name] = String(kv.value ?? "");
  const child = spawn(server.command, server.args ?? [], { env, stdio: ["pipe", "pipe", "pipe"] });
  let next = 1;
  const waiting = new Map();
  let stderr = "";
  child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-2000)));
  createInterface({ input: child.stdout }).on("line", (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.id !== undefined && waiting.has(msg.id)) {
      const w = waiting.get(msg.id);
      waiting.delete(msg.id);
      w(msg);
    }
  });
  const closed = new Promise((r) => child.on("close", (code) => r(code)));
  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = next++;
      const t = setTimeout(() => {
        waiting.delete(id);
        reject(new Error(`${method}: no answer in ${MCP_WAIT_MS} ms${stderr ? ` (${stderr.trim().split("\n").pop()})` : ""}`));
      }, MCP_WAIT_MS);
      waiting.set(id, (msg) => {
        clearTimeout(t);
        if (msg.error) reject(new Error(`${method}: ${msg.error.message ?? JSON.stringify(msg.error)}`));
        else resolve(msg.result);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  const notify = (method, params = {}) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  const early = closed.then((code) => {
    throw new Error(`the tool server ended (exit ${code})${stderr ? `: ${stderr.trim().split("\n").pop()}` : ""}`);
  });
  early.catch(() => {});
  await Promise.race([call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "pill-e2e-scripted-acp", version: "1" } }), early]);
  notify("notifications/initialized");
  return {
    call: (m, p) => Promise.race([call(m, p), early]),
    close() {
      try {
        child.stdin.end();
      } catch {}
      setTimeout(() => child.kill("SIGTERM"), 500).unref();
    },
  };
}

const resultText = (r) => (r?.content ?? []).map((c) => (c?.type === "text" ? c.text : "")).join("");

/** One Pill tool call, shown in the turn as a tool call with its outcome. */
async function toolCall(mcp, id, name, args) {
  update({ sessionUpdate: "tool_call", toolCallId: id, title: `pill ${name}`, kind: "other", status: "in_progress", rawInput: args });
  try {
    const r = await mcp.call("tools/call", { name, arguments: args });
    const text = resultText(r);
    update({ sessionUpdate: "tool_call_update", toolCallId: id, status: r?.isError ? "failed" : "completed", content: [{ type: "content", content: { type: "text", text: text.slice(0, 4000) } }] });
    return { ok: !r?.isError, text };
  } catch (e) {
    update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "failed" });
    return { ok: false, text: String(e?.message ?? e) };
  }
}

// ---------------------------------------------------------------- what each marker does

async function hello(nonce) {
  for (const piece of ["scripted ", "hello ", `${nonce} `, "from the ", "sandbox"]) {
    say(piece);
    await sleep(60);
  }
  return "end_turn";
}

async function hold(token) {
  state.held = token;
  state.heldEnd = null;
  const end = Date.now() + HOLD_MOST_MS;
  for (let i = 0; Date.now() < end; i++) {
    if (state.cancelled) {
      state.heldEnd = "cancelled";
      return "cancelled";
    }
    say(`holding ${token} ${i}\n`);
    await sleep(HOLD_EVERY_MS);
  }
  say(`hold ${token} ended with no steer\n`);
  state.heldEnd = "timed out";
  return "end_turn";
}

async function steer(token) {
  say(`steer-ack ${token} after hold ${state.held ?? "none"} (hold ${state.heldEnd ?? "still running"})`);
  return "end_turn";
}

/** Calls a Pill tool the server lists, or through `tool_run` when it is not one of the thread's core tools. */
async function pillTool(mcp, names, id, name, args) {
  if (names.includes(name)) return toolCall(mcp, id, name, args);
  if (names.includes("tool_run")) return toolCall(mcp, id, "tool_run", { name, args });
  return { ok: false, text: `${name} is not listed, nor tool_run (${names.length} tools)` };
}

async function listTools(mcp) {
  const listed = await mcp.call("tools/list", {});
  return (listed?.tools ?? []).map((t) => t.name);
}

async function mcpRoundTrip(nonce) {
  const server = pillServer();
  if (!server) {
    say(`mcp-fail ${nonce}: session/new gave no stdio tool server (${state.mcp.length} server(s))`);
    return "end_turn";
  }
  let mcp;
  try {
    mcp = await mcpOpen(server);
    const names = await listTools(mcp);
    const r = await pillTool(mcp, names, `mcp-${nonce}`, "wiki_read", { slug: `pill-e2e-${nonce}` });
    say(`mcp-${r.ok ? "ok" : "fail"} ${nonce}: server ${server.name}, ${names.length} tools listed, wiki_read answered ${r.text.length} chars: ${r.text.replace(/\s+/g, " ").slice(0, 600)}`);
  } catch (e) {
    say(`mcp-fail ${nonce}: ${String(e?.message ?? e).slice(0, 400)}`);
  } finally {
    mcp?.close();
  }
  return "end_turn";
}

/**
 * Git's environment for the thread's folder: no terminal, no system config,
 * and GIT_CEILING_DIRECTORIES at the folder's parent, so git never finds a
 * repository above the thread's own folder.
 */
export function gitEnv(folder, env = process.env) {
  let real = folder;
  try {
    real = realpathSync(folder);
  } catch {}
  return { ...env, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_CEILING_DIRECTORIES: dirname(real) };
}

/** Whether `path` is `folder` or inside it, both resolved. */
const inside = (path, folder) => {
  try {
    const p = realpathSync(path);
    const f = realpathSync(folder);
    return p === f || p.startsWith(f.endsWith(sep) ? f : f + sep);
  } catch {
    return false;
  }
};

/**
 * The thread's checkout: its folder when that is a git work tree, else the one
 * repository directly under it (several repositories each get a folder of
 * their own). Never one above the folder, nor outside it: the ceiling stops
 * git's search at the folder, and the work tree found must be inside it.
 */
export function findCheckout(folder) {
  const env = gitEnv(folder);
  const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: folder, encoding: "utf8", env });
  const at = top.status === 0 ? top.stdout.trim() : "";
  if (at && inside(at, folder)) return realpathSync(at);
  let found = [];
  try {
    found = readdirSync(folder, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(folder, d.name, ".git")));
  } catch {}
  if (found.length !== 1) return null;
  const child = join(folder, found[0].name);
  const own = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: child, encoding: "utf8", env });
  const childTop = own.status === 0 ? own.stdout.trim() : "";
  return childTop && inside(childTop, folder) && inside(childTop, child) && inside(child, childTop) ? realpathSync(childTop) : null;
}

/** The handoff id a `branch_publish` answer names. */
const handoffOf = (text) => /\bgho_[0-9A-Za-z]+/.exec(text)?.[0] ?? null;

async function gitPush(slug, nonce) {
  const names0 = credentialNames();
  const files = credentialFiles();
  say(`cred-audit ${nonce}: env names [${names0.join(", ")}]; files [${files.join(", ")}]\n`);
  const dir = findCheckout(state.cwd);
  if (!dir) {
    say(`git-fail ${nonce}: no git checkout in the thread's folder ${state.cwd}`);
    return "end_turn";
  }
  const env = gitEnv(state.cwd);
  const git = (...args) => spawnSync("git", args, { cwd: dir, encoding: "utf8", env });
  const origin = git("config", "--get", "remote.origin.url").stdout.trim();
  say(`git-origin ${nonce}: ${origin || "(none)"}\n`);
  const branch = `pill-e2e-${nonce}`;
  const file = `pill-e2e-${nonce}.txt`;
  writeFileSync(join(dir, file), `${nonce}\n`);
  const steps = [
    ["checkout", "-q", "-B", branch],
    ["add", file],
    ["-c", "user.name=pill-e2e", "-c", "user.email=pill-e2e@example.invalid", "commit", "-q", "-m", `pill-e2e ${nonce}`],
  ];
  for (const s of steps) {
    const r = git(...s);
    if (r.status !== 0) {
      say(`git-fail ${nonce}: git ${s.filter((x) => !x.startsWith("user.")).join(" ")}: ${(r.stderr || r.stdout).trim().slice(-300)}`);
      return "end_turn";
    }
  }
  const commit = git("rev-parse", "HEAD").stdout.trim();
  const server = pillServer();
  if (!server) {
    say(`git-fail ${nonce}: commit ${commit} made, but session/new gave no tool server for branch_push`);
    return "end_turn";
  }
  let mcp;
  try {
    mcp = await mcpOpen(server);
    const names = await listTools(mcp);
    const pub = await pillTool(mcp, names, `publish-${nonce}`, "branch_publish", { folder: dir, branch, note: `pill-e2e ${nonce}` });
    const handoff = handoffOf(pub.text);
    say(`git-publish ${nonce}: ${pub.ok && handoff ? `handoff ${handoff}` : `failed: ${pub.text.replace(/\s+/g, " ").slice(0, 400)}`}\n`);
    if (!pub.ok || !handoff) return "end_turn";
    const push = await pillTool(mcp, names, `push-${nonce}`, "branch_push", { handoff, remote_branch: `wip/${slug}` });
    say(`git-${push.ok ? "ok" : "fail"} ${nonce}: branch ${branch} commit ${commit} as wip/${slug}; branch_push: ${push.text.replace(/\s+/g, " ").slice(0, 400)}`);
  } catch (e) {
    say(`git-fail ${nonce}: commit ${commit}: ${String(e?.message ?? e).slice(0, 400)}`);
  } finally {
    mcp?.close();
  }
  return "end_turn";
}

async function prompt(id, params) {
  const text = promptText(params);
  const m = marker(text);
  let stop = "end_turn";
  try {
    if (!m) {
      say("scripted agent: no pill-e2e marker in this prompt");
    } else if (m.kind === "hello") stop = await hello(m.a);
    else if (m.kind === "hold") stop = await hold(m.a);
    else if (m.kind === "steer") stop = await steer(m.a);
    else if (m.kind === "mcp") stop = await mcpRoundTrip(m.a);
    else if (m.kind === "git") stop = await gitPush(m.a, m.b ?? "nonce");
  } catch (e) {
    say(`scripted agent failed: ${String(e?.message ?? e).slice(0, 400)}`);
  }
  answer(id, { stopReason: stop });
}

// ---------------------------------------------------------------- the ACP loop

export function main() {
  createInterface({ input: process.stdin }).on("line", (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    const { id, method, params } = msg;
    if (method === undefined) return; // an answer to something it never asks
    switch (method) {
      case "initialize":
        return answer(id, { protocolVersion: 1, agentCapabilities: { loadSession: false, promptCapabilities: { image: false, audio: false, embeddedContext: true } }, authMethods: [] });
      case "authenticate":
        return answer(id, {});
      case "session/new":
        state.session = `scripted-${process.pid}`;
        state.cwd = params?.cwd || state.cwd;
        state.mcp = Array.isArray(params?.mcpServers) ? params.mcpServers : [];
        return answer(id, { sessionId: state.session });
      case "session/prompt":
        if (state.inFlight) return failure(id, -32000, "a prompt is already running");
        state.cancelled = false;
        state.inFlight = prompt(id, params).finally(() => (state.inFlight = null));
        return;
      case "session/cancel":
        state.cancelled = true;
        return;
      default:
        if (id !== undefined) {
          if (/^session\/set_/.test(method)) return answer(id, {});
          return failure(id, -32601, `method not found: ${method}`);
        }
    }
  });
  process.stdin.on("end", () => setTimeout(() => process.exit(0), 200));
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  // Asked what it is (`devin --version`, a harness's version check): say so and end, never wait on stdin.
  if (process.argv.slice(2).some((a) => ["--version", "-V", "version", "--help", "-h"].includes(a))) {
    process.stdout.write("pill-e2e scripted ACP agent 1.0.0\n");
    process.exit(0);
  }
  main();
}
