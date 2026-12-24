// B33: a reply's parts keep their slots as it streams (`slots` in
// md/split.ts), so the markdown still arriving is never drawn again from
// nothing (its key is the block it follows, never its words), a closed
// block keeps its own slot by what it is (never handed another block's
// state when older text arrives above it), the slots already drawn keep
// their order when it does (so nothing is taken out and put back), and a
// part that reads as it did is the same object.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const { split, slots } = await load("md/split");

const CHART = '```chart\n{"kind":"bar","labels":["a"],"series":[{"name":"s","values":[1]}]}\n```';
const TABLE = '```table\n{"columns":[{"key":"k"}],"rows":[{"k":1}]}\n```';
const view = (id) => "```html-view\n" + JSON.stringify({ id, html: `<p>${id}</p>`, height: 120 }) + "\n```";
const run = (cmd) => "```sh\n$ " + cmd + "\n```";

/** Streams `text` into `slots` a few characters at a time, as a reply arrives: every step's slots. */
function streamed(text, size = 7) {
  let was = new Map();
  const steps = [];
  for (let at = size; ; at += size) {
    const { out, kept } = slots(split(text.slice(0, Math.min(at, text.length))), was);
    was = kept;
    steps.push(out);
    if (at >= text.length) return steps;
  }
}

/** A step's part by key. */
const byKey = (step) => new Map(step.map((p) => [p.key, p]));

test("the markdown still arriving keeps its key from its first word to its last", () => {
  const text = "## Heading\n\nSome **bold** words and a list:\n\n- one\n- two\n\nAnd `code` too, at length, word after word after word.";
  const steps = streamed(text, 4);
  assert.ok(steps.length >= 20, `${steps.length} steps`);
  for (const s of steps) assert.deepEqual(s.map((p) => p.key), ["md@^"]);
  // Its words change, its key does not: the slot is keyed by place, never by content.
  assert.notEqual(steps[0][0].text, steps.at(-1)[0].text);
});

test("a block closing above the words still arriving leaves their slots and its own as they were", () => {
  const text = `Before the chart.\n\n${CHART}\n\nBetween them.\n\n${TABLE}\n\n${view("v1")}\n\nAfter them all, still arriving word by word.`;
  for (const size of [3, 5, 8, 14]) {
    const steps = streamed(text, size);
    const last = steps.at(-1);
    assert.deepEqual(last.map((p) => p.kind), ["md", "chart", "md", "table", "view", "md"]);
    assert.deepEqual(last.filter((p) => p.kind === "md").map((p) => p.key), ["md@^", `md@${last[1].key}`, `md@${last[4].key}`]);
    // A closed block is keyed by what it is, and is the very same object on every step after it closed.
    for (const block of last.filter((p) => p.kind !== "md")) {
      assert.equal(block.key, `${block.kind}:${block.raw}`);
      const first = steps.findIndex((s) => byKey(s).has(block.key));
      for (const s of steps.slice(first)) assert.equal(byKey(s).get(block.key), block, `${size}: ${block.kind} made again`);
    }
    // Markdown is keyed by the block it follows: md@^ before any.
    for (const s of steps) s.forEach((p, i) => p.kind === "md" && assert.equal(p.key, `md@${i ? s[i - 1].key : "^"}`));
    // The words still arriving keep their key while they grow: the tail is rekeyed only on the step a block closes.
    for (let i = 1; i < steps.length; i++) {
      const [prev, now] = [steps[i - 1].at(-1), steps[i].at(-1)];
      const closed = steps[i].filter((p) => p.kind !== "md").length !== steps[i - 1].filter((p) => p.kind !== "md").length;
      if (prev.kind === "md" && now.kind === "md" && !closed) assert.equal(now.key, prev.key, `${size}: the tail rekeyed at step ${i}`);
    }
  }
});

test("older text arriving above a reply leaves each block in its own slot", () => {
  // The thread read further back: its older page's words join the head of the reply (`takeOlder` in sync), and they
  // hold blocks of their own, the same kinds as the blocks already drawn.
  const later = `Then the tests.\n\n${run("npm test")}\n\n${view("results")}\n\nAll green.`;
  const earlier = `First the install.\n\n${run("npm ci")}\n\n${view("setup")}\n\n`;
  const before = slots(split(later), new Map());
  const after = slots(split(earlier + later), before.kept);
  const keyOf = (out, kind, needle) => out.find((p) => p.kind === kind && p.raw.includes(needle))?.key;
  // Each block that was drawn keeps its key, and its very object: its job, its view's state, stay its own.
  for (const [kind, needle] of [["run", "npm test"], ["view", "results"]]) {
    const was = before.out.find((p) => p.kind === kind && p.raw.includes(needle));
    assert.equal(keyOf(after.out, kind, needle), was.key, `${needle} moved slots`);
    assert.equal(after.out.find((p) => p.key === was.key), was);
  }
  // The older blocks are slots of their own, never one a later block had.
  const old = [keyOf(after.out, "run", "npm ci"), keyOf(after.out, "view", "setup")];
  for (const k of old) assert.ok(k && !before.out.some((p) => p.key === k), `older block took ${k}`);
  // Keys stay unique.
  const keys = after.out.map((p) => p.key);
  assert.equal(new Set(keys).size, keys.length);
  // Every slot drawn before is still there, in the same order, and the same object: the list only gains rows, so
  // nothing on the page is taken out and put back (Safari, with no moveBefore, would reload the view's frame).
  const kept = after.out.filter((p) => before.out.some((q) => q.key === p.key));
  assert.deepEqual(kept.map((p) => p.key), before.out.map((p) => p.key));
  for (const p of before.out.filter((p) => p.kind !== "md")) assert.equal(after.out.find((q) => q.key === p.key), p);
});

test("the same text twice gives the same objects, and the same block twice gets two slots", () => {
  const text = `Words.\n\n${CHART}\n\nMore.\n\n${CHART}\n\nEnd.`;
  const one = slots(split(text), new Map());
  const two = slots(split(text), one.kept);
  assert.equal(two.out.length, one.out.length);
  two.out.forEach((p, i) => assert.equal(p, one.out[i]));
  const keys = one.out.map((p) => p.key);
  assert.equal(new Set(keys).size, keys.length);
  assert.deepEqual(keys, ["md@^", `chart:${CHART}`, `md@chart:${CHART}`, `chart:${CHART}#1`, `md@chart:${CHART}#1`]);
});

test("a block's raw is the block alone and never changes once it has closed: blank lines, spaces and CRs after it", () => {
  for (const [name, before, after] of [
    ["LF", "Words.\n\n", "\n\n\nMore words after it."],
    ["CRLF", "Words.\r\n\r\n", "\r\n\r\nMore words after it."],
    ["trailing spaces", "Words.\n\n", "   \t\n\nMore words after it."],
  ]) {
    const block = name === "CRLF" ? CHART.replace(/\n/g, "\r\n") : CHART;
    const text = before + block + after;
    // One character at a time: from the moment the block closes, its raw (and so its object) stays exactly the same.
    const steps = streamed(text, 1);
    const charts = steps.map((s) => s.find((p) => p.kind === "chart")).filter(Boolean);
    assert.ok(charts.length > after.length - 1, `${name}: the block closed`);
    assert.equal(charts[0].raw, block.trimEnd(), name);
    for (const c of charts) assert.equal(c, charts[0], `${name}: the block changed after it closed (${JSON.stringify(c.raw.slice(-4))})`);
  }
  // The words around keep their own blank lines.
  assert.deepEqual(split(`Words.\n\n${CHART}\n\nMore`).filter((p) => p.kind === "md").map((p) => p.text), ["Words.\n\n", "\n\nMore"]);
});
