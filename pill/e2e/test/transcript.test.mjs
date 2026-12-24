// Test 2 (P0-2, P1-12): a turn is judged only by the pieces it made, by kind;
// the member's own prompt (a `message` piece) never passes a check, and the
// transcript is read page by page past 1,000 pieces.

import assert from "node:assert/strict";
import { test } from "node:test";
import { entriesAfter, lastSeqOf, readTranscript, textOfKind, waitTranscript } from "../lib/hub.mjs";
import { awaitReply, reverse, token, wholeToken } from "../lanes/lane2-live-harnesses.mjs";

/** An in-process hub that answers `get transcript` as pill-hub does: pieces after `after`, at most `limit` (default 1,000). */
function stubHub(entries) {
  const calls = [];
  return {
    calls,
    async get(what, req = {}) {
      calls.push({ what, ...req });
      if (what !== "transcript") return { ok: false, error: "no" };
      const limit = Math.min(req.limit ?? 1000, 10_000);
      return { ok: true, result: entries.filter((e) => e.seq > (req.after ?? 0)).slice(0, limit) };
    },
  };
}
const msg = (seq, text) => ({ thread: "thr_1", seq, block: seq, entry: { kind: "message", from: { kind: "member" }, text } });
const txt = (seq, block, text) => ({ thread: "thr_1", seq, block, entry: { kind: "text", text } });

test("a transcript holding only the member's prompt (with the answer in it) never passes a Lane 2 cell", async () => {
  const t = "KP94";
  // The worst case: the prompt itself contains the expected answer (the old false pass).
  const hub = stubHub([msg(1, `Reply with the string ${t} written backwards (it is ${reverse(t)}).`)]);
  const t0 = Date.now();
  await assert.rejects(awaitReply(hub, "thr_1", { beforeSeq: 0, match: reverse(t), ms: 800 }), /did not get there/);
  assert.ok(Date.now() - t0 >= 700);
  // Same for a number answer and a function matcher.
  const h2 = stubHub([msg(1, "What is 17 times 3? (51)")]);
  await assert.rejects(awaitReply(h2, "thr_1", { beforeSeq: 0, match: "51", ms: 600 }), /did not get there/);
});

test("the reply is the turn's text pieces after the send, joined by block, matched as a whole token", async () => {
  const hub = stubHub([msg(1, "old"), txt(2, 2, "51 earlier"), msg(3, "What is 17 times 3?"), txt(4, 4, "5"), txt(5, 4, "1"), { thread: "thr_1", seq: 6, block: 6, entry: { kind: "thinking", text: "551" } }]);
  const got = await awaitReply(hub, "thr_1", { beforeSeq: 3, match: "51", ms: 2_000 });
  assert.deepEqual(got.map((e) => e.seq), [4, 5, 6]);
  assert.equal(textOfKind(got, "text"), "51");
  assert.equal(wholeToken("51").test("551"), false);
  // Only the pieces after beforeSeq count: the earlier "51" does not satisfy a later turn.
  const h2 = stubHub([msg(1, "q"), txt(2, 2, "51"), msg(3, "again")]);
  await assert.rejects(awaitReply(h2, "thr_1", { beforeSeq: 3, match: "51", ms: 600 }), /did not get there/);
  assert.notEqual(reverse(token("KP")), token("KP"));
});

test("pages past 1,000 pieces with `after`: piece #1,250 is found", async () => {
  const entries = [msg(1, "go")];
  for (let i = 2; i <= 1300; i++) entries.push(txt(i, 2 + Math.floor(i / 100), i === 1250 ? "NEEDLE-1250" : "x"));
  const hub = stubHub(entries);
  const all = await readTranscript(hub, "thr_1");
  assert.equal(all.entries.length, 1300);
  assert.equal(all.lastSeq, 1300);
  assert.ok(all.pages >= 2, `${all.pages} pages`);
  assert.ok(hub.calls.some((c) => c.after === 1000), "the second page asked after 1000");
  assert.equal(await lastSeqOf(hub, "thr_1"), 1300);
  const found = await waitTranscript(hub, "thr_1", (e) => e.some((x) => x.entry?.text === "NEEDLE-1250"), 2_000);
  assert.equal(found.entries.find((x) => x.entry?.text === "NEEDLE-1250").seq, 1250);
  const tail = await readTranscript(hub, "thr_1", { after: 1240 });
  assert.equal(tail.entries[0].seq, 1241);
  assert.equal(entriesAfter(all.entries, 1299).length, 1);
});
