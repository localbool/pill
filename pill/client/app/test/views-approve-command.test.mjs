// SEC-1: Approve in a View sends the action as it was shown (`views/commands.ts`), so the record can refuse a yes to one
// published again since. Its script, machine and secrets are in `closure_sha256`; its schedule is not, so both are sent.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const C = await load("views/commands", {
  "../sync": "const send = (name, args) => { globalThis.__approveSent.push([name, args]); return { answer: Promise.resolve(globalThis.__approveAnswer) }; };",
});
const PAGE = "spg_01JD0000000000000000000001";
const CLOSURE = `sha256:${"a".repeat(64)}`;

async function approve(shown, answer = { ok: true }) {
  globalThis.__approveSent = [];
  globalThis.__approveAnswer = answer;
  const done = await C.approveAction(PAGE, shown);
  return { done, sent: globalThis.__approveSent };
}

test("Approve says the version and the schedule it was shown", async () => {
  const { done, sent } = await approve({ name: "prs", closure_sha256: CLOSURE, schedule_ms: 60_000 });
  assert.equal(done.ok, true);
  assert.deepEqual(sent, [["sidebar_page.action_approve", { page: PAGE, action: "prs", expected_closure_sha256: CLOSURE, expected_schedule_ms: 60_000 }]]);
});

test("one that runs only when asked says so, never leaving the schedule out", async () => {
  const { sent } = await approve({ name: "prs", closure_sha256: CLOSURE, schedule_ms: null });
  assert.deepEqual(sent[0][1], { page: PAGE, action: "prs", expected_closure_sha256: CLOSURE, expected_schedule_ms: null });
});

test("a yes the record refuses as stale reads as what to do next", async () => {
  const { done } = await approve({ name: "prs", closure_sha256: CLOSURE, schedule_ms: null }, { ok: false, reason: "this action changed since you were shown it: review it again, then approve it" });
  assert.deepEqual(done, { ok: false, why: "This action changed since you were shown it: review it again, then approve it" });
});
