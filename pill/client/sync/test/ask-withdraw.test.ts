// What an `ask.withdraw` draws ahead of the hub's answer (src/predict.ts): an open ask leaves the copy at once, as an
// answered one does; anything else draws nothing, so a refused or stale dismissal never hides a row.

import { test } from "node:test";
import assert from "node:assert/strict";

import { PREDICT } from "../src/predict.js";
import type { Json, Row } from "../src/frames.js";

const ASK = "ask_dismiss";

function predict(args: Json, rows: Record<string, Row>) {
  return PREDICT["ask.withdraw"]!(args, {
    id: "cmd_withdraw",
    member: "mem_me",
    now: 1_000,
    all: () => [],
    get: (kind, key) => (kind === "ask" ? rows[key] : undefined),
  });
}

const ask = (state: string): Row => ({ id: ASK, state, title: "Ship the notes?", parts: [] });

test("an open ask leaves the copy at once", () => {
  assert.deepEqual(predict({ ask: ASK, note: "Not needed" }, { [ASK]: ask("open") }), [{ kind: "ask", key: ASK, row: null }]);
  // The note is optional.
  assert.deepEqual(predict({ ask: ASK }, { [ASK]: ask("open") }), [{ kind: "ask", key: ASK, row: null }]);
});

test("a missing id, an ask not in the copy, or one already closed draws nothing", () => {
  assert.deepEqual(predict({}, { [ASK]: ask("open") }), []);
  assert.deepEqual(predict({ ask: 42 }, { [ASK]: ask("open") }), []);
  assert.deepEqual(predict(null, { [ASK]: ask("open") }), []);
  assert.deepEqual(predict({ ask: "ask_unknown" }, { [ASK]: ask("open") }), []);
  assert.deepEqual(predict({ ask: ASK }, { [ASK]: ask("answered") }), []);
  assert.deepEqual(predict({ ask: ASK }, { [ASK]: ask("withdrawn") }), []);
});
