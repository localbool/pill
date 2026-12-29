// An open ask's parts as the hub's record has them (`askRow.ts` `partsHeard`), read before a part of its own controls is
// sent (`AskView.tsx`, `AskCard.tsx`): with no page, on a stand-in for the hub's line; and what is then planned from them.

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadMany } from "./ts.mjs";

const [R, P] = await loadMany(["asks/askRow", "asks/planOwn"], {
  "../sync": "const read = (name, args) => globalThis.__read(name, args); const link = () => 1; const the = () => ({ row: () => null, watchRow: () => () => undefined });",
  "../ui": "const str = (v) => (typeof v === 'string' ? v : '');",
  "../thread/pending": "const droppedHere = () => {};",
});

const ID = "ask_1";
const words = (text) => ({ value: { kind: "text", text } });
const other = { id: "p1", required: true, spec: { kind: "text" } };
const secret = { id: "p2", required: true, spec: { kind: "secret" } };
const extra = { id: "extra", required: false, spec: { kind: "text" } };
const COPY = [other, secret, extra];

/** `partsHeard` where the record has `parts`, and the copy `copy`. */
const heard = (parts, copy = COPY, state = "open") => {
  globalThis.__read = async () => ({ rows: [{ id: ID, state, parts }] });
  return R.partsHeard(ID, () => copy);
};
/** What goes before the secret, with words typed in `extra`. */
const first = (rows) => {
  const plan = P.planBefore(rows, "p2", {
    asked: new Set(COPY.map((p) => p.id)),
    staged: () => null,
    qOf: (part) => ({ part, value: part.id === "extra" ? words("mine").value : null }),
    sendable: (q) => !!q.value,
    touched: (q) => idOf(q) === "extra",
    own: (p) => p.id === "p2",
  });
  return plan.go?.map(idOf);
};
const idOf = (q) => q.part.id;

test("the record's parts decide: the other question answered, taken out or made optional elsewhere closes the ask", async () => {
  assert.deepEqual(first(await heard(COPY)), [], "nothing new: the ask stays open, the secret goes alone");
  assert.deepEqual(first(await heard([{ ...other, answer: words("x") }, secret, extra])), ["extra"], "answered");
  const out = await heard([secret, extra]);
  assert.deepEqual(out.map((p) => p.id), ["p2", "extra"]);
  assert.deepEqual(first(out), ["extra"], "taken out");
  assert.deepEqual(first(await heard([{ ...other, required: false }, secret, extra])), ["extra"], "made optional");
  const when = { answered: { part: "extra" } };
  assert.deepEqual((await heard([{ ...other, when }, secret, extra]))[0].when, when, "asked on another condition");
  assert.equal((await heard(COPY, [{ ...other, when }, secret, extra]))[0].when, null, "or on none any more");
});

test("a part the record alone has is there too, and one required keeps the ask open", async () => {
  const more = { id: "p5", required: true, spec: { kind: "text" } };
  const rows = await heard([{ ...other, answer: words("x") }, secret, extra, more]);
  assert.deepEqual(rows.map((p) => p.id), ["p1", "p2", "extra", "p5"]);
  assert.deepEqual(first(rows), []);
});

test("a part keeps the words it is drawn with here, and an answer the hub has not taken yet", async () => {
  const drawn = [{ ...other, answer: words("on its way") }, secret, { ...extra, updated_rev: 3, spec: { kind: "text", question: "As read" } }];
  const rows = await heard([other, secret, { ...extra, updated_rev: 9, spec: { kind: "text", question: "Rewritten" } }], drawn);
  assert.deepEqual(rows[0].answer, words("on its way"));
  assert.deepEqual([rows[2].spec.question, rows[2].updated_rev], ["As read", 3]);
  assert.deepEqual((await heard([{ ...other, answer: words("the hub's") }], drawn))[0].answer, words("the hub's"), "the hub's own first");
});

test("the copy is read once the record is in, not as it was before the wait", async () => {
  let copy = COPY;
  globalThis.__read = async () => {
    copy = [{ ...other, answer: words("heard meanwhile") }, secret, extra];
    return { rows: [{ id: ID, state: "open", parts: COPY }] };
  };
  assert.deepEqual((await R.partsHeard(ID, () => copy))[0].answer, words("heard meanwhile"));
});

test("none where the ask is closed, not there or not read, nor after three seconds", async (t) => {
  assert.equal(await heard(COPY, COPY, "answered"), null, "closed");
  globalThis.__read = async () => ({ rows: [] });
  assert.equal(await R.partsHeard(ID, () => COPY), null, "not there");
  globalThis.__read = () => Promise.reject(new Error("offline"));
  assert.equal(await R.partsHeard(ID, () => COPY), null, "not read");

  t.mock.timers.enable({ apis: ["setTimeout"] });
  globalThis.__read = () => new Promise(() => {});
  let got = "waiting";
  const done = R.partsHeard(ID, () => COPY).then((r) => (got = r));
  t.mock.timers.tick(2_999);
  await new Promise((r) => setImmediate(r));
  assert.equal(got, "waiting");
  t.mock.timers.tick(1);
  await done;
  assert.equal(got, null, "timed out");
});
