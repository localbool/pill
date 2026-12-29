// What goes before a part answered by its own controls (`planOwn.ts`), with no page: each plan is replayed on a model of
// the hub written apart from the app's own rules, so an answer it would refuse, or take and then clear, is caught. First
// the shapes that once lost an answer, then many asks drawn at random (always the same ones: the seed is fixed).

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const W = await load("asks/when");
const P = await load("asks/planOwn");

const chosen = (o) => ({ kind: "chosen", options: [o] });
const words = (text) => ({ kind: "text", text });
const is = (part, option) => ({ selected: { part, option } });
const not = (when) => ({ not: when });
const says = (part, value) => ({ equals: { part, value } });
const given = (part) => ({ answered: { part } });
const GIVEN = { kind: "given" };
const YES = { kind: "yes" };
const NO = { kind: "no" };

// ---- The hub, as `reduce/ask.rs` takes answers ----

function holds(when, look) {
  if (when.all) return when.all.every((w) => holds(w, look));
  if (when.any) return when.any.some((w) => holds(w, look));
  if (when.not) return !holds(when.not, look);
  if (when.answered) return look(when.answered.part) !== null;
  if (when.equals) return look(when.equals.part)?.kind === when.equals.value;
  return look(when.selected.part)?.options?.includes(when.selected.option) === true;
}
/** Answers taken one by one: refused on a part not asked, and those on a branch it closes cleared (`clear_unasked`). */
function hubOf(parts, answers = {}) {
  const got = new Map(Object.entries(answers));
  const asked = (id) => {
    const p = parts.find((x) => x.id === id);
    return !p.when || holds(p.when, (q) => (asked(q) ? (got.get(q) ?? null) : null));
  };
  return {
    asked,
    has: (id) => got.has(id),
    closed: () => parts.every((p) => p.required === false || got.has(p.id) || !asked(p.id)),
    /** What it cleared, or null when refused. */
    answer(id, value) {
      if (!asked(id)) return null;
      got.set(id, value);
      const cleared = [];
      for (let again = true; again; ) {
        again = false;
        for (const p of parts) if (got.has(p.id) && !asked(p.id)) (got.delete(p.id), cleared.push(p.id), (again = true));
      }
      return cleared;
    },
  };
}

// ---- The page: each part with what the member `put` in it, else what was recommended ----

function planFor(parts, pid, answers = {}, value = GIVEN) {
  const rows = parts.map((p) => ({ ...p, answer: answers[p.id] ? { value: answers[p.id] } : null }));
  const valueOf = (p) => p.put ?? (p.recommended ? chosen(p.recommended) : null);
  const staged = (id) => {
    const p = rows.find((x) => x.id === id);
    return p && !p.answer && !p.own ? valueOf(p) : null;
  };
  const asked = W.activePartIds(rows, staged);
  const page = {
    asked,
    staged,
    qOf: (part) => ({ part, value: valueOf(part) }),
    sendable: (q) => !q.part.own && !q.part.begun && !!q.value,
    touched: (q) => !!q.part.put || !!q.part.begun,
    own: (p) => !!p.own,
  };
  return { asked, page, behind: P.leavesBehind(rows, pid, page, value), alone: P.leavesBehind(rows, pid, page, value, true), plan: P.planBefore(rows, pid, page, value) };
}
const goes = ({ plan }) => ("go" in plan ? plan.go.map((q) => q.part.id) : { stuck: plan.stuck?.part.id ?? null });

const secret = (over = {}) => ({ id: "key", own: true, ...over });
const optional = (id, over = {}) => ({ id, required: false, ...over });

test("a secret the hub asks already: words typed beside it go first where it closes the ask, and only then", () => {
  const typed = optional("note", { put: words("the team's number") });
  assert.deepEqual(goes(planFor([secret(), typed], "key")), ["note"], "it closes the ask: the words first");
  assert.deepEqual(goes(planFor([secret(), typed, { id: "more" }], "key")), [], "another required question keeps it open: they stay on the page");
  assert.deepEqual(goes(planFor([secret(), optional("note")], "key")), [], "nothing typed: nothing sent for the member");
  assert.deepEqual(goes(planFor([secret(), optional("note", { recommended: "a" })], "key")), [], "nor a recommendation they never touched");
  assert.deepEqual(goes(planFor([secret(), optional("note", { begun: true })], "key")), { stuck: "note" }, "begun and not finished: named, nothing sent");
  assert.deepEqual(goes(planFor([secret(), optional("pick", { recommended: "a" }), optional("note", { put: words("x"), when: is("pick", "a") })], "key")), ["pick", "note"], "with the recommended pick they hang on");
  assert.deepEqual(goes(planFor([secret(), optional("other", { own: true }), typed], "key")), ["note"], "never another part of its own controls");
});

test("what a press would leave behind: only what the member put in, in a question of the page the press does not wait on", () => {
  const typed = optional("note", { put: words("the team's number") });
  const more = { id: "more" };
  const behind = (parts, answers) => planFor(parts, "key", answers).behind;
  assert.equal(behind([secret(), typed, more]), true, "words typed");
  assert.equal(behind([secret(), optional("note", { begun: true }), more]), true, "or begun");
  assert.equal(behind([secret(), optional("note"), more]), false, "nothing typed");
  assert.equal(behind([secret(), optional("note", { recommended: "a" }), more]), false, "a recommendation is not theirs");
  assert.equal(behind([secret(), typed, more], { note: words("sent before") }), false, "answered already");
  assert.equal(behind([secret(), optional("note", { put: words("x"), when: is("more", "a") }), more]), false, "not on the page");
  const how = { id: "how", put: chosen("app") };
  const under = optional("key", { own: true, when: is("how", "app") });
  assert.equal(behind([how, under, more]), false, "what it waits on goes before it anyway");
  assert.equal(behind([how, under, typed, more]), true, "beside that, words are left");
  assert.equal(behind([{ id: "how", begun: true }, under, typed, more]), false, "held back by one not finished: nothing goes, so nothing is left");
});

test("what a press would leave behind: words its own condition reads, once they no longer go before it", () => {
  const more = { id: "more" };
  const how = { id: "how", put: chosen("app") };
  const typed = optional("note", { put: words("the team's number") });
  const either = secret({ when: { any: [is("how", "app"), given("note")] } });
  const asked = planFor([how, either, typed, more], "key", { how: chosen("app") });
  assert.deepEqual(goes(asked), [], "asked already: nothing goes before it while the ask stays open");
  assert.equal(asked.behind, true, "so the words would stay behind");
  // Not asked yet, and one of the two is enough to bring it in: the other does not go.
  const both = planFor([how, either, typed, more], "key");
  assert.equal(goes(both).length, 1, "one of them goes");
  assert.equal(both.behind, true, "the other is left");
  const one = planFor([how, either, optional("note"), more], "key");
  assert.deepEqual([goes(one), one.behind], [["how"], false], "the one it needs goes: nothing is left");
  assert.equal(one.alone, true, "but not from a card, which sends nothing before it on an ask that stays open");
});

test("an \"any\" of a \"not\" and a branch resting on a recommended pick: stopped before anything goes, the question named", () => {
  // `note` is asked while (p0 is not b and p2 is not a) or p1 is a; the hub asks it already, and p1 is only recommended.
  const when = { any: [{ all: [not(is("p0", "b")), not(is("p2", "a"))] }, is("p1", "a")] };
  const p0 = optional("p0", { put: chosen("b") });
  const p1 = optional("p1", { recommended: "a" });
  const p2 = optional("p2");
  const note = optional("note", { put: words("mine"), when });
  assert.deepEqual(goes(planFor([secret(), p0, p1, p2, note], "key")), { stuck: "note" }, "refused once p0 is b");
  assert.deepEqual(goes(planFor([secret(), note, p0, p1, p2], "key")), { stuck: "note" }, "or taken, then cleared by p0");
  assert.deepEqual(goes(planFor([secret(), p0, { ...p1, put: chosen("a") }, p2, note], "key")), ["p0", "p1", "note"], "p1 picked: all of it goes");
  // The same behind the answer the secret waits on.
  const how = { id: "how", recommended: "app" };
  assert.deepEqual(goes(planFor([how, optional("key", { own: true, when: is("how", "app") }), p0, p1, p2, note], "key")), { stuck: "note" });

  assert.deepEqual(goes(planFor([secret(), optional("p0", { put: chosen("b") }), p1, p2, optional("note", { when })], "key", { note: words("sent before") })), { stuck: "p1" }, "one answered already is kept too: what it rests on is named");
  const own = secret({ when: { any: [not(is("p0", "b")), is("p1", "a")] } });
  assert.deepEqual(goes(planFor([{ id: "first" }, own, p0, p1], "key", { first: words("x") })), { stuck: "p1" }, "nor is the secret itself left unasked");
});

test("M2: the same answers in an order that keeps them all; with none, the one that would clear another is named", () => {
  // The hub asks both already; `why` is asked until `how` is a, or once `who` is.
  const why = { any: [not(is("how", "a")), is("who", "a")] };
  const how = optional("how", { put: chosen("a") });
  const who = optional("who", { put: chosen("a"), when: is("how", "a") });
  const typed = optional("why", { put: words("mine"), when: why });
  assert.deepEqual(goes(planFor([secret(), how, typed, who], "key")), ["how", "who", "why"], "listed between them, it goes after both");
  assert.deepEqual(goes(planFor([secret(), typed, how, who], "key")), ["how", "who", "why"], "or first");
  // Answered already, it can't be put after them: on the way `how` clears it.
  assert.deepEqual(goes(planFor([secret(), how, optional("why", { when: why }), who], "key", { why: words("sent before") })), { stuck: "how" }, "never a stop that names nothing");
});

test("M3: a yes or a no is read as what it is: a follow-up it brings in keeps the ask open, one it does not lets it close", () => {
  const typed = optional("note", { put: words("mine") });
  const onYes = [secret(), typed, { id: "when", when: says("key", "yes") }];
  assert.deepEqual(goes(planFor(onYes, "key", {}, YES)), [], "asked on yes: the ask stays open, the words stay on the page");
  assert.deepEqual(goes(planFor(onYes, "key", {}, NO)), ["note"], "no closes it: the words first");
  const unlessYes = [secret(), typed, { id: "whyNot", when: not(says("key", "yes")) }];
  assert.deepEqual(goes(planFor(unlessYes, "key", {}, YES)), ["note"], "asked unless yes: yes closes it");
  assert.deepEqual(goes(planFor(unlessYes, "key", {}, NO)), [], "and no does not");
  assert.deepEqual(goes(planFor([secret(), typed, { id: "x", when: given("key") }], "key", {}, NO)), [], "any answer brings it in");
});

test("M4: a question the press itself closes neither goes nor holds it back", () => {
  const whyNot = (over) => optional("whyNot", { when: not(given("key")), ...over });
  const typed = optional("note", { put: words("mine") });
  assert.deepEqual(goes(planFor([secret(), whyNot({ begun: true })], "key")), [], "begun: it goes with the press");
  assert.deepEqual(goes(planFor([secret(), whyNot({ put: words("no key yet") }), typed], "key")), ["note"], "written: never sent to be cleared");
  const onNo = optional("whyNot", { begun: true, when: not(says("key", "yes")) });
  assert.deepEqual(goes(planFor([secret(), onNo], "key", {}, YES)), [], "closed by a yes");
  assert.deepEqual(goes(planFor([secret(), onNo], "key", {}, NO)), { stuck: "whyNot" }, "still asked after a no: named");
  // Closed on the page only by a recommendation that does not go: the hub still asks it, so its words are not dropped.
  const both = not({ all: [given("key"), is("pick", "a")] });
  const pick = optional("pick", { recommended: "a" });
  assert.deepEqual(goes(planFor([secret(), pick, optional("note", { put: words("mine"), when: both })], "key")), ["note"]);
  // One answered already that the press closes is no loss either.
  assert.deepEqual(goes(planFor([secret(), whyNot(), typed], "key", { whyNot: words("sent before") })), ["note"]);
});

test("lostIn: the first answer refused or cleared, and none when every one is kept", () => {
  const parts = [{ id: "a" }, { id: "b", when: not(is("a", "x")) }, { id: "c", when: is("a", "x") }];
  const all = new Set(["a", "b", "c"]);
  const A = { id: "a", value: chosen("x") };
  const B = { id: "b", value: words("b") };
  assert.equal(P.lostIn(parts, [A], "c", all), null);
  assert.equal(P.lostIn(parts, [A, B], "c", all), "b", "refused");
  assert.equal(P.lostIn(parts, [B, A], "c", all), "b", "cleared");
  assert.equal(P.lostIn(parts, [], "c", all), "c", "the part pressed is not asked yet");
  const had = [parts[0], { ...parts[1], answer: { value: words("b") } }, parts[2]];
  assert.equal(P.lostIn(had, [A], "c", all), "b", "one answered before");
  assert.equal(P.lostIn(had, [A], "c", new Set(["a", "c"])), null, "not one the page itself no longer asks");
});

test("no plan ever has an answer refused or cleared, nor closes the ask on something typed", () => {
  let seed = 0x5eed;
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const one = (list) => list[Math.floor(rnd() * list.length)];
  const cond = (ids, nots, deep = 0) => {
    const r = rnd();
    if (deep < 2 && r < 0.45) return { [r < 0.3 ? "any" : "all"]: [cond(ids, nots, deep + 1), cond(ids, nots, deep + 1)] };
    if (nots && r > 0.7) return not(cond(ids, nots, deep + 1));
    const id = one(ids);
    // The part pressed is no choice: read by its yes or no, or by whether it is answered.
    if (id === "key") return rnd() < 0.3 ? given("key") : says("key", one(["yes", "no"]));
    return rnd() < 0.15 ? given(id) : is(id, one(["a", "b"]));
  };
  const seen = new Set();
  const count = { plain: { go: 0, lost: 0, unnamed: 0 }, nots: { go: 0, lost: 0, unnamed: 0 } };
  const pressed = { yes: 0, no: 0, given: 0 };
  for (let n = 0; n < 60_000; n++) {
    const nots = n % 2 === 1;
    const size = 3 + Math.floor(rnd() * 4);
    const parts = [];
    // Made after some of the others, which it may wait on; those after it may wait on it.
    const keyAt = rnd() < 0.5 ? size : Math.floor(rnd() * size);
    const key = () => parts.push({ id: "key", own: true, required: rnd() < 0.5, ...(parts.length && rnd() < 0.6 ? { when: cond(parts.map((p) => p.id), nots) } : {}) });
    for (let i = 0; i < size; i++) {
      if (i === keyAt) key();
      const when = i > 0 && rnd() < 0.6 ? { when: cond(parts.map((p) => p.id), nots) } : {};
      const put = rnd() < 0.45 ? { put: chosen(one(["a", "b"])) } : rnd() < 0.08 ? { begun: true } : {};
      parts.push({ id: `p${i}`, required: rnd() < 0.3, ...(rnd() < 0.5 ? { recommended: one(["a", "b"]) } : {}), ...put, ...when });
    }
    if (keyAt === size) key();
    // Listed in any order: a condition may read a part further down.
    parts.sort(() => rnd() - 0.5);
    const answers = {};
    for (const p of parts) if (!p.own && rnd() < 0.15 && hubOf(parts, answers).asked(p.id)) answers[p.id] = p.put ?? chosen("a");
    const before = hubOf(parts, answers);
    if (Object.keys(answers).some((id) => !before.asked(id)) || before.closed()) continue;
    const value = { kind: one(["yes", "no", "given"]) };
    const { asked, page, plan } = planFor(parts, "key", answers, value);
    if (!asked.has("key")) continue;
    const shape = JSON.stringify([parts, answers, value]);
    if (seen.has(shape)) continue;
    seen.add(shape);
    const tally = nots ? count.nots : count.plain;
    pressed[value.kind]++;
    // What the page still asks with the part answered and the rest as it stands.
    const left = Object.fromEntries(parts.filter((p) => !p.own && !answers[p.id]).flatMap((p) => (page.staged(p.id) ? [[p.id, page.staged(p.id)]] : [])));
    const then = hubOf(parts, { ...left, ...answers, key: value });
    if (!("go" in plan)) {
      if (!plan.stuck) {
        tally.unnamed++;
        continue;
      }
      const { id, begun } = plan.stuck.part;
      assert.ok(asked.has(id) && !answers[id], `names an open question on the page: ${shape}`);
      // One not finished holds the part back only where the press leaves it asked, or the part waits on it.
      if (begun && before.asked("key")) assert.ok(then.asked(id) || parts.some((p) => p.put && W.prerequisitePartIds(parts, p.id).includes(id)), `${id} goes with the press: ${shape}`);
      if (page.sendable(plan.stuck)) tally.lost++;
      continue;
    }
    tally.go++;
    const hub = hubOf(parts, answers);
    const kept = new Set(Object.keys(answers).filter((id) => asked.has(id)));
    for (const q of plan.go) {
      const cleared = hub.answer(q.part.id, q.value);
      assert.ok(cleared, `${q.part.id} refused: ${shape}`);
      kept.add(q.part.id);
      assert.deepEqual(cleared.filter((id) => kept.has(id)), [], `cleared by ${q.part.id}: ${shape}`);
    }
    assert.ok(hub.asked("key"), `the part pressed is asked: ${shape}`);
    for (const id of hub.answer("key", value)) if (kept.has(id)) assert.ok(!then.asked(id), `${id} cleared by the press, though the page keeps it: ${shape}`);
    if (hub.closed()) for (const p of parts) if ((p.put || p.begun) && !p.own && asked.has(p.id) && hub.asked(p.id)) assert.ok(kept.has(p.id), `${p.id} left behind on a closed ask: ${shape}`);
  }
  console.log(`plans: ${JSON.stringify({ ...count, pressed })}`);
  assert.ok(count.plain.go > 5_000 && count.nots.go > 5_000, "enough of both");
  assert.equal(count.plain.lost, 0, "with no \"not\", nothing sendable ever holds the part back");
  assert.ok(count.nots.lost > 0, "with one, the replay is what stops some");
  assert.deepEqual([count.plain.unnamed, count.nots.unnamed], [0, 0], "every stop names its question");
  assert.ok(Math.min(...Object.values(pressed)) > 3_000, "yes, no and a value given alike");
});
