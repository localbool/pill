// What a thread's receipts of decided asks cost the hub (`asks/askReceipts.ts`), and its cards' files (`asks/askPins.ts`):
// one read an ask however many draw it, a few out at once however many there are, none for what was read a moment ago, and
// one read of every card's files. The same on a page, against a real hub: asks-notices-gate.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const beat = () => new Promise((r) => setTimeout(r, 0));

/** The module over a stand-in hub: `out` is every read begun, answered by hand. */
async function receipts() {
  const s = (globalThis.__rc = { out: [], kept: new Map(), age: new Map(), most: 0, now: 0 });
  const mod = await load("asks/askReceipts", {
    "./askRow": `const S = globalThis.__rc;
      const keptAsk = (id) => S.kept.get(id), keptSince = (id) => (S.age.has(id) ? S.age.get(id) : Infinity);
      const fetchAsk = (id, how) => { S.now++; S.most = Math.max(S.most, S.now); return new Promise((ok, no) => S.out.push({ id, how, ok: (r) => (S.now--, ok(r)), no: (e) => (S.now--, no(e)) })); };`,
  });
  return { ...mod, s };
}

test("one ask drawn many times is read once", async () => {
  const { receiptRow, s } = await receipts();
  const all = Promise.all(Array.from({ length: 5 }, () => receiptRow("a")));
  await beat();
  assert.deepEqual(s.out.map((r) => [r.id, r.how]), [["a", "again"]]);
  s.out[0].ok({ id: "a", state: "answered" });
  assert.deepEqual((await all).map((r) => r.state), Array(5).fill("answered"));
});

test("a long thread's receipts go out a few at a time, every one of them in the end", async () => {
  const { receiptRow, AT_ONCE, s } = await receipts();
  const ids = Array.from({ length: 30 }, (_, i) => `ask${i}`);
  const all = Promise.all(ids.map((id) => receiptRow(id).then((r) => r.id, () => "failed")));
  await beat();
  assert.equal(s.out.length, AT_ONCE, "the rest wait their turn");
  for (let i = 0; i < ids.length; i++) {
    // One that fails gives its place up as one read does.
    if (i === 3) s.out[i].no(new Error("the line dropped"));
    else s.out[i].ok({ id: s.out[i].id, state: "answered" });
    await beat();
  }
  assert.deepEqual(await all, ids.map((id, i) => (i === 3 ? "failed" : id)), "in the order asked");
  assert.equal(s.most, AT_ONCE);
  assert.equal(s.out.length, ids.length, "none twice");
});

test("what was read a moment ago is taken as it is; older, it is read again", async () => {
  const { receiptRow, FRESH_MS, s } = await receipts();
  s.kept.set("a", { id: "a", state: "answered", rev: 1 });
  s.age.set("a", FRESH_MS - 1);
  assert.equal((await receiptRow("a")).rev, 1);
  assert.equal(s.out.length, 0, "no read");
  s.age.set("a", FRESH_MS);
  const read = receiptRow("a");
  assert.equal(s.out.length, 1);
  s.out[0].ok({ id: "a", rev: 2 });
  assert.equal((await read).rev, 2);
});

test("an answer just taken is never told by a read that was out before it, and those who ask share the next", async () => {
  const { receiptRow, s } = await receipts();
  const before = receiptRow("a");
  const [one, two] = [receiptRow("a", true), receiptRow("a", true)];
  s.out[0].ok({ id: "a", state: "open" });
  assert.equal((await before).state, "open");
  await beat();
  assert.deepEqual(s.out.map((r) => r.how), ["again", "fresh"], "one more read, for both");
  s.out[1].ok({ id: "a", state: "answered" });
  assert.deepEqual([(await one).state, (await two).state], ["answered", "answered"]);
  // One waiting for its turn has not looked yet: it will do.
  for (const id of ["w", "x", "y", "z"]) void receiptRow(id);
  void receiptRow("q");
  void receiptRow("q", true);
  await beat();
  for (const r of s.out.slice(2)) r.ok({ id: r.id });
  await beat();
  assert.equal(s.out.filter((r) => r.id === "q").length, 1);
});

test("the files of every card drawn together are one read", async () => {
  globalThis.__pinReads = [];
  const { pinsOfAsk } = await load("asks/askPins", {
    "../deliverables/hubBridge": `const readManyPins = (q) => { globalThis.__pinReads.push(q); return q.asks.includes("bad") ? Promise.reject(new Error("no")) : Promise.resolve({ pins: q.asks.filter((a) => a !== "none").map((ask) => ({ subject: { kind: "ask", ask }, deliverables: [{ deliverable: "d-" + ask }] })) }); };`,
  });
  const got = await Promise.all(["a", "b", "a", "none"].map((a) => pinsOfAsk(a)));
  assert.deepEqual(globalThis.__pinReads, [{ asks: ["a", "b", "none"] }]);
  assert.deepEqual(got.map((p) => p.map((x) => x.deliverable)), [["d-a"], ["d-b"], ["d-a"], []]);
  await Promise.all(Array.from({ length: 60 }, (_, i) => pinsOfAsk(`n${i}`)));
  assert.deepEqual(globalThis.__pinReads.slice(1).map((r) => r.asks.length), [50, 10], "at most 50 a read, as the hub takes");
  await assert.rejects(pinsOfAsk("bad"), /no/);
});
