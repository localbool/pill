// A turn's height before it is drawn (thread/turnHeight.ts): from what it holds and the pane's width, no page read.
// Longer words, a narrower pane, code and cards make it taller; the same turn at the same width is worked out once.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const { textHeight, turnHeight, turnEstimator } = await load("thread/turnHeight");

const ag = (key, blocks) => ({ kind: "ag", key, head: key, harness: null, model: null, at: 0, end: 0, blocks, live: false, how: null, error: null, ended: null });
const text = (t) => ({ kind: "text", key: "x", text: t, open: true, at: 0, end: 0 });

test("longer words and a narrower pane are taller; a blank line is a gap, not a line", () => {
  const para = "word ".repeat(200);
  assert.ok(textHeight(para, 400) > textHeight(para, 1000));
  assert.ok(textHeight(para + para, 700) > textHeight(para, 700));
  assert.ok(textHeight("a\n\nb", 700) < textHeight("a\nx\nb", 700));
});

test("code lines are never wrapped, each its own line", () => {
  const code = "```\n" + Array.from({ length: 30 }, () => "x".repeat(300)).join("\n") + "\n```";
  const h = textHeight(code, 400);
  assert.ok(h >= 30 * 20 && h < 30 * 20 + 80, `${h}`);
});

test("a reply with cards and work is taller than its words alone, and each estimate errs tall of the words", () => {
  const words = ag("a", [text("hello ".repeat(80))]);
  const more = ag("b", [text("hello ".repeat(80)), { kind: "work", key: "w", items: [], from: 0, to: 0, open: false }, { kind: "ask", key: "k", ask: "a", at: 0, end: 0 }]);
  assert.ok(turnHeight(more, 800) > turnHeight(words, 800));
  assert.ok(turnHeight(words, 800) >= textHeight("hello ".repeat(80), 800 - 24));
  const me = { kind: "me", key: "m", text: "short", at: 0, from: null, mentions: [] };
  assert.ok(turnHeight(me, 390) >= 40 && turnHeight(me, 390) < 120, `${turnHeight(me, 390)}`);
  assert.ok(turnHeight({ kind: "sys", key: "s", summary: "x", text: "x", at: 0, from: null }, 800) < 80);
});

test("an unlaid-out pane (width 0) is taken as a usual one, never as no room", () => {
  const t = ag("a", [text("hello ".repeat(300))]);
  assert.ok(Number.isFinite(turnHeight(t, 0)) && turnHeight(t, 0) < turnHeight(t, 300));
});

test("kept by turn and width: the same turn made anew is not worked out again, another width or more words is", () => {
  const est = turnEstimator();
  const a = ag("a", [text("hello ".repeat(100))]);
  const h = est(a, 800);
  assert.equal(est({ ...a }, 800), h);
  assert.ok(est(a, 400) > h);
  assert.ok(est(ag("a", [text("hello ".repeat(400))]), 800) > h);
});

test("worked out for widths in 16px steps: a pane resized a pixel at a time gives the same estimate until it crossed one", () => {
  const est = turnEstimator();
  const a = ag("a", [text("hello ".repeat(1000))]);
  // Worked out at each width as it is, these differ; asked in steps, both are 800's.
  assert.notEqual(turnHeight(a, 793), turnHeight(a, 807), "the widths wrap the words otherwise");
  assert.equal(est(a, 793), turnHeight(a, 800));
  assert.equal(est(a, 807), turnHeight(a, 800));
  assert.equal(est(a, 830), turnHeight(a, 832));
  // Not laid out yet (no width): as before, a usual pane.
  assert.equal(est(ag("b", [text("hi")]), 0), turnHeight(ag("b", [text("hi")]), 0));
});
