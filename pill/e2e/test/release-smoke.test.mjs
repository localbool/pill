// The release gate's own judgements: its arguments, the model each harness runs, when a turn passed.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ROUTER_HARNESSES, candidateModels, judgeTurn, lastFailure, modelsRun, parseArgs, pooled, saidHi, wrongModel } from "../lib/release-smoke.mjs";

const path = (p) => fileURLToPath(new URL(p, import.meta.url));
const NEEDED = ["--hub", "h", "--node", "n", "--router", "http://127.0.0.1:8317"];

test("the harnesses are the ones the hub serves from pill-router", () => {
  const src = readFileSync(path("../../crates/record/src/reduce/account.rs"), "utf8");
  const list = src.match(/const PILL_ROUTER_SHIPPED: &\[&str\] = &\[([^\]]*)\]/)[1];
  assert.deepEqual([...ROUTER_HARNESSES].sort(), [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort());
});

test("arguments: defaults, and what is refused", () => {
  const got = parseArgs([...NEEDED.slice(0, 5), "http://127.0.0.1:8317//"], "linux");
  assert.equal(got.router, "http://127.0.0.1:8317");
  assert.deepEqual(got.harnesses, ROUTER_HARNESSES);
  assert.equal(got.guard, "strict");
  assert.equal(parseArgs(NEEDED, "darwin").guard, "attributed");
  assert.deepEqual(parseArgs([...NEEDED, "--harnesses", "pi, codex,pi"]).harnesses, ["pi", "codex"]);
  for (const bad of [["--hub", "h"], [...NEEDED, "--harnesses", "cursor"], [...NEEDED, "--harnesses", ","], [...NEEDED, "--turn-ms", "soon"], [...NEEDED, "--guard", "off"], [...NEEDED, "--out"], [...NEEDED, "--what"], [...NEEDED, "stray"]]) assert.throws(() => parseArgs(bad), Error, bad.join(" "));
});

test("a bad call exits 2 and starts nothing", () => {
  const r = spawnSync(process.execPath, [path("../release-os-harness-smoke.mjs"), "--hub", "/no/such/pill-hub", "--node", "/no/such/pill-node", "--router", "http://127.0.0.1:9"], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /no file at \/no\/such\/pill-hub/);
});

const model = (id, harnesses, wires, more = {}) => ({ id, available: true, dry: false, image_generation: false, recommended_harnesses: harnesses, wires, ...more });
const CLAUDE = [["claude-code", "opencode", "pi"], ["anthropic", "openai_chat"]];
const GPT = [["codex", "opencode", "pi"], ["openai_responses", "openai_chat"]];
const LEASED = [["antigravity"], ["antigravity_grant"]];
const OPEN = [["opencode", "pi", "muse"], ["openai_chat"]];

test("models: named for the harness, in a wire it speaks, served now, small and newest first", () => {
  const caps = {
    models: [
      model("claude-opus-5-6", ...CLAUDE),
      model("claude-haiku-4-5-20251001", ...CLAUDE),
      model("claude-haiku-5-5", ...CLAUDE),
      model("gpt-5.6-luna", ...GPT),
      model("gpt-6-luna", ...GPT),
      model("gpt-7-luna", ...GPT, { available: false }),
      model("gpt-8-luna", ...GPT, { dry: true }),
      model("gemini-4-neon", ...LEASED),
      model("gemini-4-hydrogen-high", ...LEASED),
      model("gemini-4-hydrogen", ...LEASED),
      model("gemini-nano-banana-3", ["antigravity"], [], { image_generation: true }),
      model("glm-5.3-flash", ...OPEN),
      model("kimi-k3", ...OPEN),
    ],
  };
  const of = (harness, synced) => candidateModels(harness, caps, synced).models;
  assert.deepEqual(of("claude-code"), ["claude-haiku-5-5", "claude-haiku-4-5-20251001", "claude-opus-5-6"]);
  assert.deepEqual(of("codex"), ["gpt-6-luna", "gpt-5.6-luna"]);
  assert.deepEqual(of("codex-security"), of("codex"));
  assert.deepEqual(of("antigravity"), ["gemini-4-hydrogen", "gemini-4-hydrogen-high", "gemini-4-neon"]);
  assert.equal(of("pi")[0], "glm-5.3-flash");
  assert.deepEqual(of("codex", ["gpt-5.6-luna"]), ["gpt-5.6-luna"], "only what the hub synced");
  assert.match(candidateModels("codex", caps, []).why, /none of the 4 models .* available now and synced/);
  assert.match(candidateModels("codex", { models: [] }).why, /names no model for it/);
});

test("Muse Code speaks the Responses API alone: chat-only models named for it are none it can run", () => {
  const chat = candidateModels("muse", { models: [model("glm-5.3-flash", ...OPEN), model("kimi-k3", ...OPEN), model("gpt-6-luna", ...GPT)] });
  assert.deepEqual(chat.models, []);
  assert.match(chat.why, /names 2 models for it, none served over openai_responses/);
  const both = candidateModels("muse", { models: [model("glm-5.3-flash", OPEN[0], ["openai_responses", "openai_chat"])] });
  assert.deepEqual(both, { models: ["glm-5.3-flash"], why: null });
  const named = [["codex", "opencode", "pi", "muse"], GPT[1]];
  const fixed = { models: [model("gpt-6-sol", ...named), model("gpt-5.6-luna", ...named), model("gpt-6-luna", ...named), model("glm-5.3-flash", ["opencode", "pi"], ["openai_chat"])] };
  assert.deepEqual(candidateModels("muse", fixed).models, ["gpt-6-luna", "gpt-5.6-luna", "gpt-6-sol"], "named for Responses models: the newest small one first");
});

test("pooled runs every one, no more at once than asked, and answers in order", async () => {
  let now = 0;
  let most = 0;
  const out = await pooled([5, 1, 3, 2], 2, async (n) => {
    most = Math.max(most, ++now);
    await new Promise((r) => setTimeout(r, n * 4));
    now--;
    return n * 10;
  });
  assert.deepEqual(out, [50, 10, 30, 20]);
  assert.equal(most, 2);
  assert.deepEqual(await pooled([], 3, () => assert.fail("nothing to run")), []);
});

test("a turn passes only when it completed, said HI and called nothing", () => {
  for (const said of ["HI", " hi.\n", "**HI**", '"Hi!"']) assert.ok(saidHi(said), said);
  for (const said of ["", "HI there", "This", "HI HI", "Error: hi"]) assert.ok(!saidHi(said), said);
  const done = { how: "completed" };
  assert.deepEqual(judgeTurn({ ended: done, reply: "HI" }), { pass: true, why: null });
  assert.match(judgeTurn({ ended: null, reply: "HI" }).why, /did not end/);
  assert.match(judgeTurn({ ended: { how: "failed", reason: "no account" }, reply: "HI" }).why, /failed: no account/);
  assert.match(judgeTurn({ ended: done, reply: " " }).why, /no reply/);
  assert.match(judgeTurn({ ended: done, reply: "Hello" }).why, /not HI/);
  assert.match(judgeTurn({ ended: done, reply: "HI", actions: [4] }).why, /1 tool$/);
});

test("a harness that ran another model than the one asked is caught", () => {
  const mark = (turn) => ({ entry: null, turn });
  const entries = [{ entry: { kind: "message" }, turn: null }, mark({ mark: "started", model: "gpt-5.6-luna" }), { entry: { kind: "text", text: "HI" } }, mark({ mark: "ended", error: null })];
  assert.deepEqual(modelsRun(entries), ["gpt-5.6-luna"]);
  assert.deepEqual(modelsRun([mark({ mark: "started", model: "" })]), []);
  assert.equal(wrongModel("muse", "gpt-5.6-luna", ["gpt-5.6-luna"]), null);
  assert.equal(wrongModel("muse", "glm-5.3-flash", ["gpt-5.6-luna"]), "it ran gpt-5.6-luna, not glm-5.3-flash");
  assert.equal(wrongModel("codex", "gpt-6-luna", ["gpt-6-luna", "gpt-6-sol"]), "it ran gpt-6-sol, not gpt-6-luna");
  assert.match(wrongModel("pi", "glm-5.3-flash", []), /did not say/);
  assert.equal(wrongModel("opencode", "glm-5.3-flash", []), null, "its driver names none");
  assert.match(wrongModel("opencode", "glm-5.3-flash", ["kimi-k3"]), /ran kimi-k3/);
  assert.equal(wrongModel("antigravity", "gemini-4-hydrogen", ["gemini-4-hydrogen-high"]), null, "the effort is in its name");
  for (const ran of ["gemini-4-neon-high", "gemini-4-hydrogen-lite", "gemini-4-hydrogen-lite-high"]) assert.ok(wrongModel("antigravity", "gemini-4-hydrogen", [ran]), ran);
  assert.ok(wrongModel("codex", "gpt-6-luna", ["gpt-6-luna-high"]), "for Antigravity alone");
});

test("a turn still being tried again says why its last try failed", () => {
  const ended = (error) => ({ entry: null, turn: { mark: "ended", error } });
  assert.equal(lastFailure([ended("first"), ended("refused"), { entry: { kind: "message" }, turn: null }]), "refused");
  assert.equal(lastFailure([ended(null)]), null);
});
