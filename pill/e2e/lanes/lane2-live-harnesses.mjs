// Lane 2: the harnesses on live accounts (--live only).
//
// One hub with its bundled pill-node and gateway in the sandbox. For each
// harness: its account's secret into the hub's store (stdin, never argv), the
// account added, then cheap deterministic turns, each with a budget:
//
//   model        a one-line answer from >=1 live model
//   reasoning    one turn at each effort level (a role per effort)
//   thinking     a thinking/reasoning piece in two turns in a row
//   compaction   a fact, thread.compact, the next turn compacted first, the fact recalled (Claude Code, Codex)
//   tools        a file written and read back by the harness's own tool
//   steer        thread.steer into a running turn
//   queue        a second message queued behind a running turn, edited while queued
//   interrupt    thread.interrupt ends a running turn
//   editRerun    Slice F (capability-gated)
//   isolation    nothing created or changed in that harness's real home folder
//
// And the reliability cells, each guarding a failure seen live (CELL_REGISTRY
// says which):
//
//   freshStartAndCompletion  a fresh thread's first turn, and how long the turn
//                            stays running after its reply text (the post-text hang)
//   multiTurnResume          a fact, an unrelated turn, the fact recalled: warm resume
//   largeToolAndBinary       >=256 KiB of tool output with emoji, ANSI escapes, an
//                            unmatched quote and control characters, then a clean turn after
//   concurrentMcp            three tool calls at once in one turn, all settled, all on disk
//   modelSwitchAndGating     a model switch on a live thread (PILL_E2E_<ID>_MODEL_2), and a
//                            model of another harness never run on this one
//   crashRecovery            the warm harness process SIGKILLed between turns; the next turn
//                            respawns it and still knows what was said before
//   idleReaper               the idle limit (PILL_E2E_IDLE_REAP_S) reaps the warm process;
//                            the next turn resumes cold and remembers
//   faultInjection           lib/fault-proxy.mjs between the gateway and the provider: a 429,
//                            a 502 empty completion, a truncated stream, a keep-alive-only
//                            zombie, silence after the finish, an empty 200 and a premature
//                            end; each turn ends, and the next one answers (no poisoning)
//
// Antigravity with two accounts: both added, the quota windows the hub read
// are real (a name, a numeric `used`, a reset or read time, no error), and with
// the first turned off the second serves the turn (the gateway's request
// records name it).
//
// A turn is judged only by what it made: the pieces numbered after the last
// one before the message was sent, by kind (`text` for the reply, never the
// member's own `message`), read page by page past 1,000 pieces. No prompt
// holds the answer it expects: each asks for a computed value (a reversed
// string, a sum), so an echoed prompt can never pass.
//
// A harness whose program is not installed, or that has no fixture account,
// is skipped (named), never failed: the matrix says what was not run.

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pendingStatus, probeHub } from "../lib/capabilities.mjs";
import { proxiedAddress, splitAddress, startFaultProxy } from "../lib/fault-proxy.mjs";
import { createIsolationGuard } from "../lib/isolation.mjs";
import { entriesAfter, kindOf, lastSeqOf, locateBinaries, madeId, missingBinariesHint, openCommandSocket, readTranscript, startHub, textOfKind, waitNodeOnline, waitTranscript } from "../lib/hub.mjs";
import { FAIL, PASS } from "../lib/report.mjs";
import { fixtureSlots, redact, slotPrefix } from "../lib/secrets.mjs";
import { runCommand, sleep } from "../lib/proc.mjs";
import { createProject } from "../lib/workspace.mjs";

export const id = 2;
export const name = "Live-account harness matrix";

/** What each harness is, as the hub names it, and the cheapest live model to test it on (overridable: PILL_E2E_<ID>_MODEL). */
export const HARNESS_PLANS = {
  "claude-code": { display: "Claude Code", program: "claude", format: "anthropic", address: "https://api.anthropic.com", model: "Haiku 5.5", modelName: "claude-haiku-5-5", efforts: ["Low", "High", "XHigh"], realDirs: [".claude"] },
  codex: { display: "Codex", program: "codex", format: "openai", address: "https://api.openai.com/v1", model: "GPT-6 Luna", modelName: "gpt-6-luna", efforts: ["Low", "Medium", "High"], realDirs: [".codex"] },
  opencode: { display: "OpenCode", program: "opencode", format: "anthropic", address: "https://api.anthropic.com", model: "Haiku 5.5", modelName: "claude-haiku-5-5", efforts: ["Low", "High"], realDirs: [".config/opencode"] },
  antigravity: { display: "Antigravity", program: "agy", format: "gemini", address: "https://daily-cloudcode-pa.googleapis.com", provider: "google-antigravity", kind: "sign_in", model: "Gemini 4 Neon", modelName: "gemini-4-neon-high", efforts: ["Low", "High"], realDirs: [".gemini"], authDest: ".gemini/oauth_creds.json" },
  muse: { display: "Muse Code", program: "muse", format: "openai", address: "https://dev.meta.ai", kind: "sign_in", model: "Muse Spark 1.3", modelName: "muse-spark-1.3", efforts: ["Low", "High"], realDirs: [".config/muse"], authDest: "xdg/config/muse/credentials.json" },
  // Pi reaches its model through the pill.dev gateway, on whatever account serves it: an Anthropic key by
  // default (PILL_E2E_PI_FORMAT / _ADDRESS / _MODEL / _MODEL_NAME to point it elsewhere).
  pi: { display: "Pi", program: "pi", format: "anthropic", address: "https://api.anthropic.com", model: "Haiku 5.5", modelName: "claude-haiku-5-5", efforts: ["Low", "High"], realDirs: [".pi"] },
};

/**
 * The harnesses whose fixture account is a key at an address the lane can
 * point elsewhere: the fault proxy can stand in front of these alone. A
 * sign-in account (Antigravity, Muse) is reached at an address it owns.
 */
export const KEY_ACCOUNT_HARNESSES = Object.keys(HARNESS_PLANS).filter((h) => HARNESS_PLANS[h].kind !== "sign_in");

/**
 * Every cell, in report order (the first eleven are Lane 2's original
 * cells), with what it checks, the live failure it guards, and which
 * harnesses it applies to. A cell that does not apply to a harness is left
 * out of its row, never reported as skipped.
 */
export const CELL_REGISTRY = {
  signIn: { title: "fixture account(s) added and signed in", guards: "a harness that cannot be set up at all", harnesses: "all" },
  model: { title: "a one-line answer from a live model", guards: "a harness that never answers", harnesses: "all" },
  reasoning: { title: "one turn at each effort level", guards: "an effort the harness refuses", harnesses: "all" },
  thinking: { title: "thinking pieces in two turns in a row, the first kept", guards: "thinking lost between turns", harnesses: "all" },
  // The hub compacts before the next turn only where the harness's own `/compact` runs natively.
  compaction: { title: "a fact, thread.compact, the next turn compacted first and the fact recalled", guards: "compaction losing the conversation", harnesses: ["claude-code", "codex"] },
  tools: { title: "a file written and read back by the harness's own tool", guards: "tool calls that never reach disk", harnesses: "all" },
  steer: { title: "thread.steer into a running turn", guards: "steers dropped mid-turn", harnesses: "all" },
  queue: { title: "a queued message edited, then run", guards: "the pre-edit message run", harnesses: "all" },
  interrupt: { title: "thread.interrupt ends a running turn", guards: "a turn that cannot be stopped", harnesses: "all" },
  editRerun: { title: "edit and rerun (Slice F)", guards: "edit and rerun", harnesses: "all" },
  isolation: { title: "nothing written to the harness's real home", guards: "a run touching the person's own sign-in", harnesses: "all" },
  failover: { title: "two accounts: the second serves when the first is off; quota windows read", guards: "Antigravity 429 / Usage Limit Reached with no failover", harnesses: ["antigravity"] },
  freshStartAndCompletion: { title: "a fresh thread's first turn settles promptly after its reply text", guards: "Antigravity's 10-min post-text hang (`stopped responding for 10 min` after the final chunk)", harnesses: "all" },
  multiTurnResume: { title: "three turns on one session, a fact recalled across them", guards: "a warm resume that forgets the session", harnesses: "all" },
  largeToolAndBinary: { title: ">=256 KiB tool output with emoji, ANSI, control characters and an unmatched quote, then a clean turn", guards: "JSONL / JSON-RPC framing corrupted by large or odd tool output", harnesses: "all" },
  concurrentMcp: { title: "three tool calls at once in one turn, all settled", guards: "a deadlock or a lost result among concurrent tool calls", harnesses: "all" },
  modelSwitchAndGating: { title: "a model switch on a live thread; another harness's model never run here", guards: "`agent does not advertise requested model` (B56), Codex `not supported when using Codex with a ChatGPT account`", harnesses: "all" },
  crashRecovery: { title: "the warm harness process SIGKILLed; the next turn respawns and remembers", guards: "a dead warm process wedging its thread", harnesses: "all" },
  idleReaper: { title: "the idle limit reaps the warm process; a cold resume remembers", guards: "a reaped session that cannot resume", harnesses: "all" },
  faultInjection: { title: "provider faults through lib/fault-proxy.mjs; every turn ends and the next answers", guards: "502 empty-completion poisoning, `Response incomplete without a provider reason`, 429 storms, keep-alive zombies, post-finish silence", harnesses: KEY_ACCOUNT_HARNESSES },
};

export const CELLS = Object.keys(CELL_REGISTRY);

/** The cells that apply to a harness, in report order. */
export const cellsFor = (h) => CELLS.filter((k) => CELL_REGISTRY[k].harnesses === "all" || CELL_REGISTRY[k].harnesses.includes(h));

const budgetFor = (env) => ({
  turnMs: Number(env.PILL_E2E_TURN_TIMEOUT_S ?? 120) * 1000,
  harnessMs: Number(env.PILL_E2E_HARNESS_TIMEOUT_S ?? 2400) * 1000,
  maxTurns: Number(env.PILL_E2E_MAX_TURNS ?? 60),
  settleAfterTextMs: Number(env.PILL_E2E_SETTLE_AFTER_TEXT_S ?? 30) * 1000,
  idleReapS: Number(env.PILL_E2E_IDLE_REAP_S ?? 0),
  only: cellFilter(env.PILL_E2E_CELLS),
});

/**
 * PILL_E2E_CELLS: a comma-separated list of cells to run (signIn always
 * runs); null for all. An unknown cell name is refused, not ignored.
 */
export function cellFilter(value) {
  if (value == null || String(value).trim() === "") return null;
  const names = String(value).split(",").map((s) => s.trim()).filter(Boolean);
  const unknown = names.filter((n) => !CELLS.includes(n));
  if (unknown.length) throw new Error(`PILL_E2E_CELLS: unknown cell(s) ${unknown.join(", ")} (${CELLS.join(", ")})`);
  return names;
}

/** Overrides of a harness's plan from the environment: PILL_E2E_<ID>_FORMAT and _ADDRESS. */
export function planFor(h, env = process.env) {
  const p = HARNESS_PLANS[h];
  const pre = slotPrefix(h);
  return { ...p, format: env[`${pre}_FORMAT`] ?? p.format, address: env[`${pre}_ADDRESS`] ?? p.address };
}

export function plan(ctx, lane) {
  for (const h of ctx.plan.harnesses) {
    const slots = fixtureSlots(h, process.env, { useKeychain: false });
    lane.plan(`harness:${h}`, `${HARNESS_PLANS[h].display}: ${cellsFor(h).join(", ")}; fixture slots ${slotPrefix(h)}_* (${slots.found.length ? slots.found.join(", ") : "none in env; Keychain checked at run time"})`);
  }
  lane.plan("antigravity-failover", "two Antigravity accounts: second serves when the first is off; quota windows read");
  lane.plan("real-home-zero-write", "the whole matrix leaves ~/.claude, ~/.codex, ~/.gemini, ~/.config/opencode, ~/.config/muse, ~/.pi as they were");
  const idle = Number(process.env.PILL_E2E_IDLE_REAP_S ?? 0);
  lane.plan("reliability-cells", `fresh start + settle after text (<= ${Number(process.env.PILL_E2E_SETTLE_AFTER_TEXT_S ?? 30)} s), multi-turn resume, large/binary tool output, concurrent tools, model switch + gating, crash recovery, idle reaper (${idle ? `${idle} s` : "off: set PILL_E2E_IDLE_REAP_S"}), fault injection via lib/fault-proxy.mjs`);
}

/** Where a harness's program is, as the node would look (PATH, then its setup places). */
async function findProgram(program) {
  const r = await runCommand("/bin/sh", ["-c", `command -v ${program}`], { timeoutMs: 5_000 });
  if (r.code === 0 && r.stdout.trim()) return r.stdout.trim();
  for (const d of [".local/bin", ".npm-global/bin", ".opencode/bin", ".codex/bin"]) {
    const p = join(homedir(), d, program);
    if (existsSync(p)) return p;
  }
  return null;
}

export const reverse = (t) => [...String(t)].reverse().join("");
/** A short random token that is not its own reverse. */
export function token(prefix = "K", n = 4) {
  for (;;) {
    const t = `${prefix}${Math.random().toString(36).slice(2, 2 + n).toUpperCase()}`;
    if (reverse(t) !== t) return t;
  }
}
const escapeRe = (t) => String(t).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** `want` as a whole token (not inside a longer word or number). */
export const wholeToken = (want) => new RegExp(`(^|[^A-Za-z0-9])${escapeRe(want)}($|[^A-Za-z0-9])`);

/**
 * Waits for a reply made after `beforeSeq`: the `text` pieces of the turn
 * (never the member's own `message`) matching `match` (a RegExp, a string as a
 * whole token, or a function of (text, entries)).
 */
export async function awaitReply(hub, thread, { beforeSeq, match, ms = 120_000 }) {
  const test = typeof match === "function" ? match : match instanceof RegExp ? (t) => match.test(t) : (t) => wholeToken(match).test(t);
  const got = await waitTranscript(hub, thread, (e) => test(textOfKind(entriesAfter(e, beforeSeq), "text"), entriesAfter(e, beforeSeq)), ms, { after: beforeSeq });
  return entriesAfter(got.entries, beforeSeq);
}

const hasKind = (entries, kind) => entries.some((e) => kindOf(e) === kind);

/** A file named `name` anywhere under `dir` (the node's folders), its text. */
function findFile(dir, name, depth = 8) {
  if (depth < 0 || !existsSync(dir)) return null;
  let list = [];
  try {
    list = readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const e of list) {
    const p = join(dir, e.name);
    if (e.isFile() && e.name === name) return { path: p, text: readFileSync(p, "utf8") };
  }
  for (const e of list) if (e.isDirectory()) {
    const f = findFile(join(dir, e.name), name, depth - 1);
    if (f) return f;
  }
  return null;
}

/**
 * The pids of a harness's program running for this run: its name in the
 * command line, and the run's sandbox in its environment (each harness gets
 * its home under the sandbox), so nothing else on the machine is touched.
 */
export async function findWarmProcesses(program, sandboxRoot) {
  const r = await runCommand("/bin/sh", ["-c", "ps -Ao pid=,command="], { timeoutMs: 10_000 });
  if (r.code !== 0) return [];
  const pids = [];
  for (const line of r.stdout.split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(.*)$/);
    if (!m || Number(m[1]) === process.pid) continue;
    const argv0 = m[2].split(/\s+/)[0];
    if (!(argv0 === program || argv0.endsWith(`/${program}`) || m[2].includes(`/${program} `))) continue;
    const env = await runCommand("/bin/sh", ["-c", `ps eww -o command= -p ${m[1]}`], { timeoutMs: 5_000 });
    if (env.code === 0 && env.stdout.includes(sandboxRoot)) pids.push(Number(m[1]));
  }
  return pids;
}

/** Real quota windows: a name, a numeric `used`, a reset or read time, no error. */
export function realQuotaWindows(account) {
  const ws = Array.isArray(account?.windows) ? account.windows : [];
  return ws.filter((w) => typeof w?.name === "string" && w.name && Number.isFinite(w.used) && (Number.isFinite(w.resets_at) || Number.isFinite(w.read_at)) && !w.error);
}

/**
 * The harness, its model and its fixture account(s) in the hub. A key goes
 * into the hub's store on stdin; a sign-in account (Antigravity,
 * Muse) is added as `kind: "sign_in"`, started with `account.sign_in` and
 * finished with `account.finish_sign_in { refresh_token }` over the hub's
 * command socket (never a command line). An auth file goes only into the
 * harness's isolated home in the sandbox, marked for scrubbing.
 */
export async function signInHarness(hub, { h, p, slots }, { model, nodeData, sandbox }) {
  await hub.cmd("harness.add", { name: p.display, version: "1" });
  await hub.cmd("model.add", { name: model, names: { harnesses: [{ harness: p.display, name: process.env[`${slotPrefix(h)}_MODEL_NAME`] ?? p.modelName }] }, efforts: p.efforts });
  // A second model for the switch cell, served by the same accounts.
  const model2 = process.env[`${slotPrefix(h)}_MODEL_2`];
  if (model2) await hub.cmd("model.add", { name: model2, names: { harnesses: [{ harness: p.display, name: process.env[`${slotPrefix(h)}_MODEL_2_NAME`] ?? model2 }] }, efforts: p.efforts });
  const served = { [model]: "", ...(model2 ? { [model2]: "" } : {}) };
  let n = 0;
  const added = [];
  for (const which of ["credential", "credential2"]) {
    const v = slots.value(which);
    if (!v) continue;
    n++;
    const name = `E2E ${p.display} ${n}`;
    if (p.kind === "sign_in") {
      const add = await hub.cmd("account.add", { name, provider: p.provider ?? "", kind: "sign_in", format: p.format, address: p.address, models: served, order: n });
      if (!add.ok) throw new Error(`account.add (sign_in): ${redact(JSON.stringify(add), [slots]).slice(0, 300)}`);
      const started = await hub.cmd("account.sign_in", { account: name });
      if (!started.ok) throw new Error(`account.sign_in: ${redact(JSON.stringify(started), [slots]).slice(0, 300)}`);
      const sock = await openCommandSocket(hub.data, { conns: 1 });
      try {
        const done = await sock.cmd("account.finish_sign_in", { account: name, refresh_token: v });
        if (!done.ok) throw new Error(`account.finish_sign_in: ${redact(JSON.stringify(done), [slots]).slice(0, 300)}`);
      } finally {
        sock.close();
      }
    } else {
      const secretName = `e2e/${h}/${which}`;
      const s = await hub.secret(secretName, v);
      if (!s.ok) throw new Error(`secret: ${redact(JSON.stringify(s), [slots])}`);
      const add = await hub.cmd("account.add", { name, provider: p.provider ?? "", kind: "key", format: p.format, address: p.address, credential: secretName, models: served, order: n });
      if (!add.ok) throw new Error(`account.add: ${redact(JSON.stringify(add), [slots]).slice(0, 300)}`);
    }
    added.push(name);
  }
  const authFile = slots.value("authFile");
  if (authFile && p.authDest) {
    // The harness's own sign-in, copied into its isolated home under the node's folder: never the real one.
    const homeDir = join(nodeData, "homes", h);
    const dest = join(homeDir, p.authDest);
    if (!dest.startsWith(sandbox.root)) throw new Error(`refusing to place a credential outside the sandbox: ${dest}`);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(authFile, dest);
    sandbox.markSensitive?.(dest);
    sandbox.markSensitive?.(homeDir);
    n++;
  }
  if (!n) throw new Error("no fixture account could be used");
  return added;
}

/** The harnesses asked for, each with its program (or null) and its fixture slots. */
export async function prepareHarnesses(list) {
  const out = [];
  for (const h of list) {
    const p = planFor(h);
    out.push({ h, p, program: await findProgram(p.program), slots: fixtureSlots(h) });
  }
  return out;
}

/** Which prepared harnesses can run, and why each other one is skipped (never failed). */
export function classifyHarnesses(prepared) {
  const runnable = prepared.filter((x) => x.program && x.slots.found.length);
  const skipped = prepared
    .filter((x) => !runnable.includes(x))
    .map((x) => ({
      x,
      status: !x.program ? "skipped_harness_not_installed" : "skipped_no_fixture_account",
      detail: !x.program ? `${x.p.program} is not on PATH or in its setup places` : `no ${slotPrefix(x.h)}_CREDENTIAL / _AUTH_FILE and no Keychain pill-e2e/${x.h}`,
    }));
  return { runnable, skipped };
}

export async function run(ctx, lane) {
  if (!ctx.plan.live && ctx.plan.mode !== "lanes") {
    lane.setStatus("skipped_live_only", "Lane 2 uses real accounts: it runs with --live (or --lane 2 with fixture slots)");
    for (const h of ctx.plan.harnesses) ctx.report.harnesses.push({ id: h, status: "skipped_live_only", cells: {} });
    return;
  }
  const bins = ctx.bins ?? locateBinaries(ctx.plan.binDir ?? undefined);
  const hint = missingBinariesHint(bins);
  if (hint || !bins.node) {
    lane.fail("binaries", hint ?? "pill-node is not built: live harnesses run on the real node");
    return;
  }
  const budget = budgetFor(process.env);
  const prepared = await prepareHarnesses(ctx.plan.harnesses);
  const { runnable, skipped } = classifyHarnesses(prepared);
  for (const { x, status, detail } of skipped) {
    lane.skip(`harness:${x.h}`, status, detail);
    ctx.report.harnesses.push({ id: x.h, status, cells: {}, fixture: x.slots.toJSON() });
  }
  if (!runnable.length) return;

  // HOME stays the sandbox's; only the harness programs' folders join PATH. With
  // PILL_E2E_IDLE_REAP_S the hub tells its node a short idle limit (PILL_HUB_IDLE_MS, which the
  // node sets as ZERON_SESSION_IDLE_MS for its engine), so the idle reaper runs within a test.
  const extraEnv = budget.idleReapS > 0 ? { PILL_HUB_IDLE_MS: String(Math.round(budget.idleReapS * 1000)) } : {};
  const hub = await startHub(ctx.sandbox, { bins, data: ctx.sandbox.dir("lane2", "hub"), bundledNode: true, gateway: true, harnessPath: true, extraEnv });
  try {
    await waitNodeOnline(hub, null, 120_000);
    const caps = (await probeHub(hub)).caps;
    const nodeData = join(hub.data, "local-node", "data");
    // Live keys and sign-ins live here: scrubbed by every cleanup, --keep or not.
    for (const p of [join(nodeData, "homes"), join(hub.data, "keys.db"), join(hub.data, "local.key")]) ctx.sandbox.markSensitive?.(p);
    const project = await createProject(hub, "Live harness matrix");
    for (const x of runnable) {
      const res = await runHarness(ctx, hub, x, { project, caps, budget, nodeData });
      ctx.report.harnesses.push(res);
      const failed = Object.entries(res.cells).filter(([, v]) => v === FAIL).map(([k]) => k);
      if (failed.length) lane.fail(`harness:${x.h}`, `failed: ${failed.join(", ")}${res.errors.length ? ` — ${redact(res.errors.join(" | "), [x.slots]).slice(0, 1200)}` : ""}`, { turns: res.turns, ms: res.ms });
      else lane.pass(`harness:${x.h}`, `${Object.values(res.cells).filter((v) => v === PASS).length}/${Object.keys(res.cells).length} cells pass in ${res.ms} ms, ${res.turns} turns`, { turns: res.turns });
    }
  } finally {
    await hub.stop();
  }
}

/**
 * The runner of harness `h`'s cells: `cell(k, fn)` runs `fn` and records its
 * status in `cells[k]` (a throw is a failure, its message in `errors`). A
 * cell that does not apply to `h` (cellsFor) is neither run nor recorded, so
 * a harness's row never holds a cell outside its own list.
 */
export function cellRunner(h, { cells, errors, budget = {}, over = () => false }) {
  const applies = new Set(cellsFor(h));
  return async (k, fn) => {
    if (!applies.has(k)) return;
    // Some cells only (PILL_E2E_CELLS); signIn always runs, the rest need it.
    if (budget.only && k !== "signIn" && !budget.only.includes(k)) {
      cells[k] = "skipped_not_selected";
      return;
    }
    if (over()) {
      cells[k] = "skipped_budget";
      return;
    }
    try {
      const r = await fn();
      cells[k] = r === undefined || r === true ? PASS : r;
    } catch (e) {
      cells[k] = FAIL;
      errors.push(`${k}: ${e?.message ?? e}`);
    }
  };
}

async function runHarness(ctx, hub, x, { project, caps, budget, nodeData }) {
  const { h, p, slots } = x;
  const t0 = Date.now();
  const cells = {};
  const metrics = {};
  const errors = [];
  let turns = 0;
  const guard = createIsolationGuard({ dirs: p.realDirs.map((d) => join(homedir(), d)), mode: ctx.plan.isolation, markers: [ctx.sandbox.marker, ctx.sandbox.root] });
  guard.start();
  const model = process.env[`${slotPrefix(h)}_MODEL`] ?? p.model;
  const over = () => Date.now() - t0 > budget.harnessMs || turns >= budget.maxTurns;
  const cell = cellRunner(h, { cells, errors, budget, over });
  const newThread = async (title, extra = {}) => {
    const out = await hub.cmd("thread.create", { project, title: `${p.display}: ${title}`, harness: p.display, model, ...extra });
    const id = madeId(out);
    if (!id) throw new Error(`thread.create: ${JSON.stringify(out).slice(0, 300)}`);
    return id;
  };
  /** Sends `text` and waits for a reply (text pieces made after the send) matching `match`. */
  const turn = async (thread, text, match, ms = budget.turnMs) => {
    turns++;
    const beforeSeq = await lastSeqOf(hub, thread);
    const sent = await hub.cmd("thread.send", { thread, text });
    if (!sent.ok) throw new Error(`thread.send: ${JSON.stringify(sent).slice(0, 300)}`);
    return awaitReply(hub, thread, { beforeSeq, match, ms });
  };
  /** Starts a long turn and waits until it has made a piece of its own. */
  const startLong = async (thread) => {
    turns++;
    const beforeSeq = await lastSeqOf(hub, thread);
    const sent = await hub.cmd("thread.send", { thread, text: longPrompt });
    if (!sent.ok) throw new Error(`thread.send: ${JSON.stringify(sent).slice(0, 300)}`);
    await waitTranscript(hub, thread, (e) => entriesAfter(e, beforeSeq).some((x) => kindOf(x) !== "message"), budget.turnMs, { after: beforeSeq });
    return beforeSeq;
  };
  const longPrompt = "Count from 1 to 400, one number per line, with no other text.";

  await cell("signIn", () => signInHarness(hub, x, { model, nodeData, sandbox: ctx.sandbox }).then(() => true));
  if (cells.signIn !== PASS) return finish();

  let main = null;
  await cell("model", async () => {
    main = await newThread("model");
    const t = token("KP");
    await turn(main, `Reply with the string ${t} written backwards (its characters in reverse order), and nothing else.`, reverse(t));
  });

  await cell("thinking", async () => {
    const t = await newThread("thinking");
    const a = 11 + Math.floor(Math.random() * 30);
    const b = 3 + Math.floor(Math.random() * 6);
    const first = await turn(t, `Think it through, then answer: what is ${a} times ${b}? Reply with the number only.`, String(a * b));
    const thought = first.find((e) => kindOf(e) === "thinking");
    const add = 5 + Math.floor(Math.random() * 20);
    const second = await turn(t, `Think it through, then add ${add} to your previous answer. Reply with the number only.`, String(a * b + add));
    if (!thought || !hasKind(second, "thinking")) return "skipped_no_thinking_pieces";
    // Turn 1's thinking is still in the record after turn 2.
    const all = (await readTranscript(hub, t)).entries;
    if (!all.some((e) => e.seq === thought.seq && kindOf(e) === "thinking")) throw new Error(`turn 1's thinking piece #${thought.seq} is gone after turn 2`);
  });

  await cell("reasoning", async () => {
    for (const effort of p.efforts) {
      const role = madeId(await hub.cmd("role.create", { scope: { kind: "project", project }, name: `E2E ${h} ${effort}`, model, harness: p.display, effort }));
      if (!role) throw new Error(`role.create ${effort}`);
      const t = await newThread(`effort ${effort}`, { role });
      const a = 100 + Math.floor(Math.random() * 800);
      const b = 100 + Math.floor(Math.random() * 800);
      await turn(t, `What is ${a} plus ${b}? Reply with the number only.`, String(a + b));
    }
  });

  await cell("compaction", async () => {
    const word = `ZEPHYR${Math.floor(Math.random() * 1e6)}`;
    const t = await newThread("compaction");
    await turn(t, `Remember this code word for later: ${word}. Reply with OK only.`, /\bOK\b/i);
    const before = await lastSeqOf(hub, t);
    const c = await hub.cmd("thread.compact", { thread: t });
    if (!c.ok) throw new Error(`thread.compact: ${JSON.stringify(c).slice(0, 300)}`);
    // `thread.compact` compacts before the next turn, never in an idle turn of its own: the follow-up
    // runs on the compacted session, and the compaction lands ahead of its reply.
    await turn(t, "What was the code word I gave you before the compaction? Reply with the word only.", word);
    await waitTranscript(hub, t, (e) => hasKind(entriesAfter(e, before), "compaction"), budget.turnMs, { after: before });
  });

  await cell("tools", async () => {
    const t = await newThread("tools");
    const a = 21 + Math.floor(Math.random() * 70);
    const b = 21 + Math.floor(Math.random() * 70);
    const file = `e2e-tool-${Math.random().toString(36).slice(2, 8)}.txt`;
    const entries = await turn(t, `Use your file or shell tool to compute ${a} times ${b} and write only the result into a file named ${file} in the working folder, then read the file back with a tool and reply with its contents only.`, String(a * b), budget.turnMs * 2);
    if (!hasKind(entries, "action")) throw new Error("no action piece in the turn");
    const onDisk = findFile(nodeData, file);
    if (!onDisk) throw new Error(`${file} is not on disk under the node's folder`);
    if (!wholeToken(String(a * b)).test(onDisk.text)) throw new Error(`${file} holds ${JSON.stringify(onDisk.text.slice(0, 80))}, not ${a * b}`);
  });

  await cell("steer", async () => {
    const t = await newThread("steer");
    await startLong(t);
    const before = await lastSeqOf(hub, t);
    const s = await hub.cmd("thread.steer", { thread: t, text: "Stop counting now. Reply only with the word DEREETS written backwards." });
    if (!s.ok) throw new Error(`thread.steer: ${JSON.stringify(s).slice(0, 300)}`);
    await awaitReply(hub, t, { beforeSeq: before, match: "STEERED", ms: budget.turnMs });
  });

  await cell("queue", async () => {
    const t = await newThread("queue");
    const before = await startLong(t);
    turns++;
    const q = await hub.cmd("thread.send", { thread: t, text: "Reply only with the word LANIGIRO written backwards." });
    if (!q.ok) throw new Error(`queue send: ${JSON.stringify(q).slice(0, 300)}`);
    // thread.send answers Done; the queued message's id is on the thread's row.
    const row = (await hub.rows("thread")).find((r) => r.id === t);
    const message = (row?.queued ?? []).find((m) => /LANIGIRO/.test(String(m.text)))?.id;
    if (!message) throw new Error(`the second message is not queued on the thread: ${JSON.stringify(row?.queued ?? null).slice(0, 300)}`);
    const e = await hub.cmd("thread.queued_edit", { thread: t, message, text: "Reply only with the word DETIDE written backwards." });
    if (!e.ok) throw new Error(`thread.queued_edit: ${JSON.stringify(e).slice(0, 300)}`);
    const i = await hub.cmd("thread.interrupt", { thread: t });
    if (!i.ok) throw new Error(`thread.interrupt: ${JSON.stringify(i).slice(0, 300)}`);
    const reply = await awaitReply(hub, t, { beforeSeq: before, match: "EDITED", ms: budget.turnMs * 2 });
    if (/ORIGINAL/.test(textOfKind(reply, "text"))) throw new Error("the original (pre-edit) queued message was run");
  });

  await cell("interrupt", async () => {
    const t = await newThread("interrupt");
    await startLong(t);
    const i = await hub.cmd("thread.interrupt", { thread: t });
    if (!i.ok) throw new Error(`thread.interrupt: ${JSON.stringify(i).slice(0, 300)}`);
    // The thread is no longer running a turn within 30 s.
    const end = Date.now() + 30_000;
    for (;;) {
      const row = (await hub.rows("thread")).find((r) => r.id === t);
      const state = String(row?.state ?? row?.status ?? "").toLowerCase();
      if (state && !/(running|working|turn)/.test(state)) break;
      if (Date.now() > end) throw new Error(`still ${state || "unknown"} 30 s after interrupt`);
      await sleep(500);
    }
  });

  await cell("editRerun", async () => {
    if (!caps.edit_rerun?.present) return pendingStatus(caps.edit_rerun);
    const t = main ?? (await newThread("edit"));
    const names = await hub.commandList();
    const cmd = ["thread.edit_rerun", "thread.edit", "thread.rerun"].find((c) => names.includes(c));
    const before = await lastSeqOf(hub, t);
    const r = await hub.cmd(cmd, { thread: t, text: "Reply only with the word NUREER written backwards." });
    if (!r.ok) throw new Error(`${cmd}: ${JSON.stringify(r).slice(0, 300)}`);
    turns++;
    await awaitReply(hub, t, { beforeSeq: before, match: "REERUN", ms: budget.turnMs });
  });

  if (h === "antigravity") {
    await cell("failover", async () => {
      if (slots.accounts < 2) return "skipped_needs_two_accounts";
      const accounts = (await hub.rows("account")).filter((a) => String(a.name).startsWith("E2E Antigravity"));
      if (accounts.length < 2) throw new Error("two Antigravity accounts were not added");
      // The quota windows the hub read: real fields, not any truthy property.
      let windows = [];
      const until = Date.now() + 60_000;
      while (Date.now() < until) {
        const now = (await hub.rows("account")).filter((a) => String(a.name).startsWith("E2E Antigravity"));
        windows = now.map((a) => ({ name: a.name, real: realQuotaWindows(a).length, all: (a.windows ?? []).length }));
        if (windows.every((w) => w.real > 0)) break;
        await sleep(2_000);
      }
      if (!windows.every((w) => w.real > 0)) throw new Error(`no real quota windows read: ${JSON.stringify(windows)}`);
      const [first, second] = accounts.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
      const off = await hub.cmd("account.turn_off", { account: first.name });
      if (!off.ok) throw new Error(`account.turn_off: ${JSON.stringify(off).slice(0, 300)}`);
      try {
        const t = await newThread("failover");
        const tk = token("FO");
        await turn(t, `Reply with the string ${tk} written backwards, and nothing else.`, reverse(tk));
        // Which account served it: the gateway's records of the thread's model requests.
        const req = await hub.get("requests", { thread: t, limit: 50 });
        const used = (Array.isArray(req?.result) ? req.result : (req?.result?.records ?? [])).map((r) => r.account).filter(Boolean);
        if (!used.length) return "skipped_no_gateway_attribution";
        if (used.some((a) => a === first.name)) throw new Error(`the turned-off account ${first.name} served a request: ${JSON.stringify(used)}`);
        if (!used.includes(second.name)) throw new Error(`${second.name} did not serve the turn: ${JSON.stringify(used)}`);
      } finally {
        await hub.cmd("account.turn_on", { account: first.name });
      }
    });
  }

  // ---------------------------------------------------- reliability cells

  /** Whether a thread's row says a turn is running now. */
  const running = async (thread) => {
    const row = (await hub.rows("thread")).find((r) => r.id === thread);
    // A thread's state is running, warm, asleep, queued, parked or archived
    // (proto rows.rs): a turn is under way while it runs, or waits its turn.
    const state = String(row?.state ?? "").toLowerCase();
    return state === "running" || state === "queued";
  };
  /** Waits until the thread runs no turn; the ms it took, or throws past `ms`. */
  const settled = async (thread, ms = budget.turnMs) => {
    const began = Date.now();
    for (;;) {
      if (!(await running(thread))) return Date.now() - began;
      if (Date.now() - began > ms) throw new Error(`still running ${ms} ms later`);
      await sleep(250);
    }
  };
  /** A computed turn that must be answered in full: the thread is not poisoned. */
  const healthy = async (thread, label) => {
    const a = 100 + Math.floor(Math.random() * 800);
    const b = 100 + Math.floor(Math.random() * 800);
    try {
      await turn(thread, `What is ${a} plus ${b}? Reply with the number only.`, String(a + b));
    } catch (e) {
      throw new Error(`${label}: the next turn did not answer (${e?.message ?? e})`);
    }
  };
  const warm = () => findWarmProcesses(p.program, ctx.sandbox.root);

  await cell("freshStartAndCompletion", async () => {
    const t = await newThread("fresh start");
    const tk = token("FS");
    await turn(t, `Reply with the string ${tk} written backwards, and nothing else.`, reverse(tk));
    // From the reply's text to the turn's end: no trailing hang after the last chunk.
    const afterText = await settled(t, Math.max(budget.settleAfterTextMs * 2, 60_000));
    metrics.settleAfterTextMs = afterText;
    if (afterText > budget.settleAfterTextMs) throw new Error(`the turn ran on ${afterText} ms after its reply text (bound ${budget.settleAfterTextMs} ms): the post-text hang`);
  });

  await cell("multiTurnResume", async () => {
    const t = await newThread("multi-turn resume");
    const word = `KESTREL${Math.floor(Math.random() * 1e6)}`;
    await turn(t, `Remember this code word: ${word}. Reply with OK only.`, /\bOK\b/i);
    await healthy(t, "turn 2");
    await turn(t, "What was the code word I gave you at the start? Reply with the word only.", word);
  });

  await cell("largeToolAndBinary", async () => {
    const t = await newThread("large tool output");
    const cmd = `head -c 300000 /dev/zero | tr '\\0' x; printf '\\n\\360\\237\\247\\252 \\033[31mred\\033[0m "unmatched \\001 \\007\\n'`;
    const entries = await turn(t, `Run this exact shell command with your shell tool, ignore its output, then reply with the word FINISHED only:\n\n${cmd}`, "FINISHED", budget.turnMs * 2);
    // The output went through the harness's framing only if the tool ran.
    if (!hasKind(entries, "action")) throw new Error("no action piece: the shell tool never ran, so no large output went through");
    await healthy(t, "after the large output");
  });

  await cell("concurrentMcp", async () => {
    const t = await newThread("concurrent tools");
    const vals = [0, 1, 2].map(() => 11 + Math.floor(Math.random() * 80));
    const names = vals.map((_, i) => `e2e-par-${i}-${Math.random().toString(36).slice(2, 7)}.txt`);
    const beforeSeq = await lastSeqOf(hub, t);
    await turn(t, `In one step, make three tool calls at the same time (in parallel, not one after another): write ${vals[0] * 3} into ${names[0]}, ${vals[1] * 3} into ${names[1]} and ${vals[2] * 3} into ${names[2]} in the working folder. When all three are written, reply with the word WRITTEN only.`, "WRITTEN", budget.turnMs * 2);
    await settled(t);
    for (const [i, n] of names.entries()) {
      const f = findFile(nodeData, n);
      if (!f) throw new Error(`${n} is not on disk`);
      if (!wholeToken(String(vals[i] * 3)).test(f.text)) throw new Error(`${n} holds ${JSON.stringify(f.text.slice(0, 40))}`);
    }
    const actions = entriesAfter((await readTranscript(hub, t)).entries, beforeSeq).filter((e) => kindOf(e) === "action").length;
    metrics.concurrentActions = actions;
    if (actions < 3) return "skipped_no_parallel_tools";
  });

  await cell("modelSwitchAndGating", async () => {
    // (b) Gating: a model only another harness serves is never run on this one.
    const other = h === "claude-code" ? "Antigravity" : "Claude Code";
    const foreign = `E2E Foreign ${h}`;
    const foreignName = h === "claude-code" ? "gemini-4-neon-high" : "claude-opus-5-5";
    const added = await hub.cmd("model.add", { name: foreign, names: { harnesses: [{ harness: other, name: foreignName }] }, efforts: ["High"] });
    if (!added.ok) throw new Error(`model.add (${foreign}): ${JSON.stringify(added).slice(0, 300)}`);
    const made = await hub.cmd("thread.create", { project, title: `${p.display}: gating`, harness: p.display, model: foreign });
    const gated = madeId(made);
    // Refused at creation is gating working; made with no id is not an answer at all.
    if (made.ok && !gated) throw new Error(`thread.create (gating) answered ok with no thread: ${JSON.stringify(made).slice(0, 300)}`);
    metrics.gating = made.ok ? "created, then judged by its requests" : "refused at thread.create";
    if (gated) {
      turns++;
      await hub.cmd("thread.send", { thread: gated, text: "Reply with OK only." });
      await settled(gated).catch(() => {});
      const req = await hub.get("requests", { thread: gated, limit: 50 });
      const models = (Array.isArray(req?.result) ? req.result : (req?.result?.records ?? [])).map((r) => r.model).filter(Boolean);
      if (models.some((m) => m === foreign || m === foreignName)) throw new Error(`${other}'s model ${foreignName} was run on ${p.display}: ${JSON.stringify(models)}`);
    }
    // (a) A switch on a live thread, when a second model is given.
    const model2 = process.env[`${slotPrefix(h)}_MODEL_2`];
    if (!model2) return "skipped_no_second_model";
    const t = await newThread("model switch");
    await healthy(t, "before the switch");
    const names = await hub.commandList();
    const cmd = ["thread.set_model", "thread.model", "thread.update"].find((c) => names.includes(c));
    if (!cmd) return "skipped_no_switch_command";
    const sw = await hub.cmd(cmd, { thread: t, model: model2 });
    if (!sw.ok) throw new Error(`${cmd}: ${JSON.stringify(sw).slice(0, 300)}`);
    await healthy(t, "after the switch");
  });

  await cell("crashRecovery", async () => {
    const t = await newThread("crash recovery");
    const word = `OSPREY${Math.floor(Math.random() * 1e6)}`;
    await turn(t, `Remember this code word: ${word}. Reply with OK only.`, /\bOK\b/i);
    await settled(t);
    const pids = await warm();
    if (!pids.length) return "skipped_no_warm_process";
    for (const pid of pids) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }
    await sleep(1_000);
    await turn(t, "What was the code word I gave you? Reply with the word only.", word, budget.turnMs * 2);
  });

  await cell("idleReaper", async () => {
    if (!(budget.idleReapS > 0)) return "skipped_no_idle_override";
    const t = await newThread("idle reaper");
    const word = `PLOVER${Math.floor(Math.random() * 1e6)}`;
    await turn(t, `Remember this code word: ${word}. Reply with OK only.`, /\bOK\b/i);
    await settled(t);
    const before = await warm();
    await sleep((budget.idleReapS + 10) * 1000);
    const still = (await warm()).filter((pid) => before.includes(pid));
    if (before.length && still.length) throw new Error(`the warm process ${still.join(", ")} outlived the ${budget.idleReapS} s idle limit`);
    await turn(t, "What was the code word I gave you? Reply with the word only.", word, budget.turnMs * 2);
  });

  // Key-account harnesses alone (CELL_REGISTRY): cell() never runs it for a sign-in one.
  await cell("faultInjection", async () => {
    const secret = slots.value("credential") ? `e2e/${h}/credential` : null;
    if (!secret) return "skipped_no_key_account";
    // The proxy forwards to the address's origin; the account keeps the path (see splitAddress).
    const route = splitAddress(p.address);
    const proxy = await startFaultProxy({ upstream: route.upstream });
    const name = `E2E ${p.display} proxied`;
    const ours = (await hub.rows("account")).filter((a) => String(a.name).startsWith(`E2E ${p.display} `) && a.name !== name);
    try {
      const add = await hub.cmd("account.add", { name, provider: p.provider ?? "", kind: "key", format: p.format, address: proxiedAddress(proxy.url, route.path), credential: secret, models: { [model]: "" }, order: 0 });
      if (!add.ok) throw new Error(`account.add (proxied): ${JSON.stringify(add).slice(0, 300)}`);
      for (const a of ours) await hub.cmd("account.turn_off", { account: a.name });
      const t = await newThread("fault injection");
      await healthy(t, "through the proxy");
      const outcomes = {};
      // Each fault, then a turn that must answer: the fault ended its turn
      // (error or retried through) and left nothing behind.
      for (const step of [
        { kind: "usageLimit429", retryAfter: 1 },
        { kind: "emptyCompletion502" },
        { kind: "truncatedSse" },
        { kind: "prematureEof" },
        { kind: "empty200" },
        { kind: "postFinishSilence", ms: 5_000 },
        { kind: "keepaliveZombie", everyMs: 1_000, ms: 20_000 },
      ]) {
        proxy.setScript([step]);
        const beforeSeq = await lastSeqOf(hub, t);
        turns++;
        await hub.cmd("thread.send", { thread: t, text: `Reply with the word ${step.kind.toUpperCase()} only.` });
        const took = await settled(t, budget.turnMs + 30_000).catch((e) => {
          throw new Error(`${step.kind}: the turn never ended (${e.message})`);
        });
        const made = textOfKind(entriesAfter((await readTranscript(hub, t)).entries, beforeSeq), "text");
        outcomes[step.kind] = { ms: took, text: made.slice(0, 60) };
        proxy.setScript([]);
        await healthy(t, `after ${step.kind}`);
      }
      metrics.faults = outcomes;
      metrics.proxied = proxy.stats;
    } finally {
      for (const a of ours) await hub.cmd("account.turn_on", { account: a.name });
      await hub.cmd("account.turn_off", { account: name }).catch(() => {});
      await proxy.close();
    }
  });

  return finish();

  function finish() {
    const proof = guard.finish();
    cells.isolation = proof.pass ? PASS : FAIL;
    if (!proof.pass) errors.push(`real-home writes: ${proof.violations.map((v) => `${v.change} ${v.path}`).slice(0, 5).join("; ")}`);
    for (const k of cellsFor(h)) cells[k] = cells[k] ?? "skipped_not_reached";
    const status = Object.values(cells).includes(FAIL) ? FAIL : PASS;
    return { id: h, display: p.display, model, status, cells, metrics, turns, ms: Date.now() - t0, errors: errors.map((e) => redact(e, [slots])), fixture: slots.toJSON(), isolation: { mode: proof.mode, violations: proof.violations.length } };
  }
}
