// One question's answer in words, and whose it is (`asks/answerWords.ts`): the wording the ask's summary, its answer bar and
// a card in a thread share, so a press sends what the row above it says. On a page, against a real hub:
// asks-notices-gate.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadMany } from "./ts.mjs";

const [W, H] = await loadMany(["asks/answerWords", "asks/held"], {
  "../sync": "const the = () => ({ watchRow: () => () => {}, row: () => undefined });",
  "../ui": "const str = (v) => (typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v)); const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);",
});
const choice = { id: "c", required: true, recommended: "a", spec: { kind: "choice", question: "Which?", options: [{ id: "a", label: "Blue" }, { id: "b", label: "Green" }] } };
const model = { id: "m", required: true, spec: { kind: "model", question: "Which model?", suggested: { model: "claude-opus-5-6", effort: "high" } } };
const text = (more = {}) => ({ id: "t", required: true, spec: { kind: "text", question: "What does it say?", ...more } });
const at = (ask, part, notes = 0) => W.stateOf(ask, part, notes);
const glance = (ask, part, notes = 0) => W.glanceOf(ask, at(ask, part, notes));

test("an answer the asker gave is theirs, however it is given: a recommendation, a model suggested, words filled in", () => {
  assert.deepEqual(glance("one", choice), { answer: "Blue", state: "recommended" });
  assert.deepEqual(glance("one", model), { answer: "claude-opus-5-6, high", state: "recommended" });
  assert.deepEqual(glance("one", text({ initial: "Hello there." })), { answer: "Hello there.", state: "recommended" });
  const all = [choice, model, text({ initial: "Hello there." })].map((p) => at("one", p));
  assert.equal(W.sendWords("one", all), "Send 3 recommended");
});

test("a row's words are the answer it would send, never a stand-in for it", () => {
  const q = at("two", model);
  assert.deepEqual(q.value, { kind: "model", model: { model: "claude-opus-5-6", effort: "high" } });
  for (const p of [choice, model, text({ initial: "Hello." })]) assert.ok(!/^(Ready|)$/.test(glance("two", p).answer), p.id);
});

test("changed by the member it is theirs, and the button stops calling it recommended", () => {
  H.hold("three", "m", { model: { model: "gemini-4-neon", harness: null, effort: null } });
  assert.equal(glance("three", model).state, "yours");
  H.hold("three", "t", { words: "Hello again." });
  assert.deepEqual(glance("three", text({ initial: "Hello." })), { answer: "Hello again.", state: "yours" });
  assert.equal(W.sendWords("three", [at("three", choice), at("three", model)]), "Send 2 answers");
  H.hold("three", "c", { picked: ["a"] });
  assert.equal(glance("three", choice).state, "yours", "the recommended option, pressed");
});

test("the member's notes waiting are what is sent, and are said so", () => {
  const g = glance("four", choice, 2);
  assert.equal(g.state, "yours");
  assert.match(g.answer, /notes \(2\)/);
});

test("nothing to send: Optional where it need not be answered, in the summary and in the bar alike", () => {
  assert.deepEqual(glance("five", { ...text(), required: false }), { answer: "Optional", state: "optional" });
  assert.deepEqual(glance("five", text()), { answer: "No answer yet", state: "open" });
  assert.equal(W.readBack(at("five", { ...text(), required: false })), "Optional");
  assert.equal(W.readBack(at("five", text())), "No answer yet");
});

test("a long answer is one line of 120 characters at most in the summary; the bar has it whole", () => {
  const long = `${"word ".repeat(400)}\n\nand more`;
  const g = glance("six", text({ initial: long }));
  assert.ok(g.answer.length <= 120 && g.answer.endsWith("…"), g.answer);
  assert.ok(W.readBack(at("six", text({ initial: long }))).endsWith("and more"));
});
