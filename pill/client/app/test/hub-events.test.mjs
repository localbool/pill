// The tests' reader of a hub's history (hub-events.mjs): every page of it, once and in order, or an error; never the
// first page given as the whole.

import { test } from "node:test";
import assert from "node:assert/strict";
import { hubEvents } from "./hub-events.mjs";

/** A hub that holds `total` events, seven to a revision, and answers at most `most` of them. */
const standIn = (total, most, asked = []) => {
  const events = Array.from({ length: total }, (_, i) => ({ seq: i + 1, rev: Math.floor(i / 7) + 1 }));
  return (_hub, { rev, after_seq, limit }) => {
    asked.push({ rev, after_seq });
    const left = events.filter((e) => e.rev > rev || (after_seq !== undefined && e.rev === rev && e.seq > after_seq));
    const result = left.slice(0, Math.min(limit, most));
    const last = result.at(-1);
    return { ok: true, result, has_more: left.length > result.length, ...(left.length > result.length ? { next_rev: last.rev, next_seq: last.seq } : {}) };
  };
};

test("every event is given once and in order, over pages that end inside a revision", () => {
  const asked = [];
  assert.deepEqual(hubEvents("", 0, standIn(25, 10, asked)).map((e) => e.seq), Array.from({ length: 25 }, (_, i) => i + 1));
  assert.deepEqual(asked, [{ rev: 0, after_seq: undefined }, { rev: 2, after_seq: 10 }, { rev: 3, after_seq: 20 }]);
  assert.deepEqual(hubEvents("", 3, standIn(25, 10)).map((e) => e.seq), [22, 23, 24, 25]);
  assert.deepEqual(hubEvents("", 0, standIn(0, 10)), []);
});

test("a hub that refuses a page is an error, not a shorter history", () => {
  const answers = standIn(25, 10);
  let calls = 0;
  assert.throws(() => hubEvents("", 0, (hub, request) => (++calls > 1 ? { ok: false, error: "gone" } : answers(hub, request))), /gone/);
});
