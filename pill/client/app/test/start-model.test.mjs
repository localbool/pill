// What new work starts on with no default model picked: the hub's word, else (before it answers) what this device last
// sent on, else its newest thread's model that runs. And a project a thread asked for is known as one a yes makes, its ids read off its ask.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const S = await load("thread/startOn");
const M = await load("kit/modelPick");
const E = await load("asks/askEdits");

const on = (model, effort = null, harness = "claude-code") => ({ model, harness, effort });
const thread = (model, at, extra = {}) => ({ id: `thr_${model}`, model, harness: "claude-code", last_at: at, joined_at: 1, origin: { kind: "member" }, ...extra });
const all = () => true;

test("the default set goes first as it is, run or not; another is never put in its place", () => {
  assert.deepEqual(S.startOn({ set: on("chosen"), used: [on("used")], hint: on("hint"), hub: on("hub"), runs: () => false }), on("chosen"));
});

test("with none set, the hub's word; before it, this device's last, then the newest used, whichever runs", () => {
  const o = { set: null, used: [on("a"), on("b")], hint: on("c"), hub: null };
  assert.deepEqual(S.startOn({ ...o, hub: on("d", "high"), runs: all }), on("d", "high"));
  assert.deepEqual(S.startOn({ ...o, runs: all }), on("c"));
  assert.deepEqual(S.startOn({ ...o, runs: (v) => v.model !== "c" }), on("a"));
  assert.deepEqual(S.startOn({ ...o, runs: (v) => v.model === "b" }), on("b"));
  assert.equal(S.startOn({ ...o, runs: () => false }), null, "none runs");
  assert.deepEqual(S.startOn({ ...o, hub: on("d"), runs: (v) => v.model !== "d" }), on("c"), "the hub's is signed out here: another that runs");
  assert.deepEqual(S.startOn({ ...o, hub: on("d"), runs: () => false }), on("d"), "none runs now: the hub's, waited for");
  assert.equal(S.startOn({ set: null, used: [], hint: null, hub: null, runs: all }), null, "nothing runs: none");
});

test("an effort a cut row leaves out comes from the same model in the same harness alone", () => {
  const cut = (hint, runs = all) => S.startOn({ set: null, used: [on("a")], hint, hub: null, runs });
  assert.deepEqual(cut(on("a", "high")), on("a", "high"));
  assert.deepEqual(cut(on("b", "high"), (v) => v.model === "a"), on("a"), "another model's effort is not its own");
  assert.deepEqual(cut(on("a", "high", "pi"), (v) => v.harness === "claude-code"), on("a"), "nor the same model's elsewhere");
});

test("only threads a person wrote in count, newest first; never a contact's, nor one in a compartment", () => {
  const used = S.usedModels(
    [
      thread("old", 10),
      thread("agents", 90, { joined_at: null }),
      thread("contact", 80, { assistant: { contact_tier: "approved" } }),
      thread("walled", 70, { project: "prj_w" }),
      thread("helper-outside", 75, { origin: { kind: "thread", thread: "thr_x" } }),
      thread("in-project", 40, { project: "prj_o", origin: { kind: "thread", thread: "thr_x" } }),
      thread("own-assistant", 50, { assistant: { contact_tier: "owner" } }),
      thread("new", 60),
      { ...thread("none", 99), model: undefined },
    ],
    new Set(["prj_w"]),
  );
  assert.deepEqual(used.map((u) => u.model), ["new", "own-assistant", "in-project", "old"]);
});

test("a model runs where the catalogue has it and it is not down or signed out; limited passes by itself", () => {
  const index = M.indexRows([
    { harness: "claude-code", model: "a" },
    { harness: "claude-code", model: "out", state: "Sign in again" },
    { harness: "claude-code", model: "soon", state: "Limited" },
  ]);
  assert.deepEqual(["a", "out", "soon", "gone"].map((m) => S.runsNow(index, on(m))), [true, false, true, false]);
  assert.equal(S.runsNow(index, on("a", null, null)), true, "naming no harness: any that runs it");
  assert.equal(S.runsNow(index, on("a", null, "pi")), false);
});

test("a harness named alone runs unless it needs a model, and the default is not one it runs", () => {
  const index = M.indexRows([{ harness: "claude-code", model: "a" }, { harness: "codex", model: "b" }]);
  const needing = ["claude-code"];
  assert.equal(S.runsAlone("antigravity", needing, null, index), true, "it brings its own");
  assert.equal(S.runsAlone("claude-code", needing, null, index), false, "its account gone: nothing to run");
  assert.equal(S.runsAlone("claude-code", needing, on("a"), index), true);
  assert.equal(S.runsAlone("claude-code", needing, on("b", null, "codex"), index), false, "the default runs elsewhere");
  assert.equal(S.runsAlone("claude-code", needing, on("a", null, null), index), true, "a default naming no harness, run there");
  assert.equal(S.runsAlone("claude-code", null, null, index), true, "not said: the hub has the last word");
});

test("a yes to a thread's new project makes one, its ids kept on the command", () => {
  const part = (args) => ({ id: "p1", spec: { kind: "change", of: { kind: "setting", command: { name: "project.create", args } } } });
  assert.equal(E.makesProject(part({ name: "Gong" })), true);
  assert.equal(E.setupMade(part({ name: "Gong" })), null, "not made yet");
  assert.deepEqual(E.setupMade(part({ name: "Gong", id: "prj_1", setup_thread: "thr_1" })), { project: "prj_1", thread: "thr_1" });
  assert.equal(E.makesProject({ id: "p1", spec: { kind: "change", of: { kind: "setting", command: { name: "rule.add", args: { text: "x" } } } } }), false);
});
