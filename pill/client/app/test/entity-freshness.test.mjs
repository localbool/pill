// A chip's state reads the newest of the hub's answers for a row the device does not keep (a hover card's, the
// resolver's), ordered by when each read was asked and kept past the resolver's minute; and a task whose row leaves the
// device is forgotten and asked again in one read, even over one on its way, its card taking the same answer, so a chip
// named by its id alone keeps its title and says how it ended. The app's entity module, with the hub, the device's copy
// and the clock stood in.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const id = (prefix, n) => `${prefix}_01M9F7${String(n).padStart(20, "0")}`;

/** The hub's answers by id, what it was asked, and whether it is away. */
const hub = new Map();
const calls = [];
let away = false;
/** Reads to hold on their way, in the order sent, until released: each answers what the hub said when it was asked. */
const holds = [];
/** The device's copy: rows by id. */
const rows = new Map();

globalThis.__entRead = async (name, args) => {
  calls.push({ name, ids: [...args.ids] });
  if (away) throw new Error("hub away");
  const answer = { entities: Object.fromEntries(args.ids.filter((i) => hub.has(i)).map((i) => [i, { ...hub.get(i) }])) };
  if (holds.length) await holds.shift();
  return answer;
};
globalThis.__entThe = () => ({ row: (_kind, i) => rows.get(i) ?? null });

/** Holds the next read; the function given back lets it land. */
function holdNext() {
  let release;
  holds.push(new Promise((r) => (release = r)));
  return () => release();
}

/** Lets every answer on its way land. */
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
};

let now = 1_800_000_000_000;
const realNow = Date.now;
Date.now = () => now;
test.after(() => {
  Date.now = realNow;
});

const E = await load("attach/entities", {
  "solid-js": 'const createSignal = (v) => { let x = v; return [() => x, (n) => { x = n; }]; };',
  "../route": "const go = () => {}, openThread = () => {}, place = () => ({ project: null });",
  "../sync": "const read = (...a) => globalThis.__entRead(...a), the = () => globalThis.__entThe();",
  "./userText": "const setTitles = () => {};",
});
const I = await load("attach/entityIds");

test("a resolver answer newer than a hover card's wins; a card's failed re-read never reads as newer", async () => {
  const thr = id("thr", 1);
  hub.set(thr, { kind: "thread", id: thr, title: "Gateway work", project: id("prj", 9), state: "running" });
  assert.equal((await E.resolveEntityDetail(thr)).state, "running");

  // Well past the card's own 30 s, the thread went quiet, and a chip of it resolved again.
  now += 45_000;
  hub.set(thr, { ...hub.get(thr), state: "quiet" });
  await E.resolveIds([thr]);
  assert.equal(E.entityDetail(thr).state, "running", "the card still keeps its older answer");
  assert.equal(E.remoteOf(thr).state, "quiet", "the resolver's newer answer is what the chip says");

  // The card asks again and the hub is away: it keeps its answer, as old as it was.
  now += 1_000;
  away = true;
  await E.resolveEntityDetail(thr, Date.now(), true);
  away = false;
  assert.equal(E.entityDetail(thr).state, "running");
  assert.equal(E.remoteOf(thr).state, "quiet");

  // A card's answer newer than the resolver's wins again.
  now += 5_000;
  hub.set(thr, { ...hub.get(thr), state: "queued" });
  await E.resolveEntityDetail(thr, Date.now(), true);
  assert.equal(E.remoteOf(thr).state, "queued");
});

test("Step A: past the resolver's minute, its newer answer still wins over an older hover card's", async () => {
  const thr = id("thr", 11);
  hub.set(thr, { kind: "thread", id: thr, title: "Another project's thread", project: id("prj", 8), state: "running" });
  assert.equal((await E.resolveEntityDetail(thr)).state, "running");
  now += 45_000;
  hub.set(thr, { ...hub.get(thr), state: "quiet" });
  await E.resolveIds([thr]);
  assert.equal(E.remoteOf(thr).state, "quiet");

  // A minute on, the resolver's kept answer lapsed; the hub still says quiet and nothing new was asked.
  now += 61_000;
  const before = calls.length;
  assert.equal(E.entityOf(thr), undefined, "the resolver's fresh answer lapsed");
  assert.equal(E.remoteOf(thr).state, "quiet", "the card's older running never comes back");
  // Another chip's answer redraws every chip: still quiet.
  await E.resolveIds([id("thr", 12)]);
  assert.equal(E.remoteOf(thr).state, "quiet");
  assert.equal(calls.slice(before).filter((c) => c.ids.includes(thr)).length, 0, "nothing asked of it again");
});

test("a task whose row leaves the device is resolved again: an id-only chip keeps its title and says Done", async () => {
  const itm = id("itm", 2);
  rows.set(itm, { id: itm, title: "Ship the gateway", project: id("prj", 9), state: "open" });
  assert.equal(E.entityOf(itm).state, "open");

  // The task closes well past a minute on: its row leaves, and nothing the resolver kept stands in for it.
  now += 61_000;
  rows.delete(itm);
  hub.set(itm, { kind: "item", id: itm, title: "Ship the gateway", project: id("prj", 9), state: "closed", task_status: "closed" });
  assert.equal(E.entityOf(itm), undefined, "what a plain-id chip read before: it would fall back to the raw id");

  // Two chips of it see the row leave in the same task: one read between them, the card taking the same answer.
  const before = calls.length;
  await Promise.all([E.rowLeft(itm), E.rowLeft(itm)]);
  assert.equal(E.entityOf(itm)?.title, "Ship the gateway");
  assert.equal(E.entityOf(itm)?.state, "closed");
  assert.equal(E.entityDetail(itm)?.task_status, "closed", "the card has the answer with no read of its own");
  assert.equal(E.remoteOf(itm)?.task_status, "closed");
  const asked = calls.slice(before);
  assert.equal(asked.length, 1, JSON.stringify(asked));
  assert.ok(asked.every((c) => c.name === "entities.resolve" && c.ids.length === 1 && c.ids[0] === itm), JSON.stringify(asked));
});

test("Step B: past the resolver's minute, a closed task's id-only chip still has its title and Done", async () => {
  const itm = id("itm", 21);
  rows.set(itm, { id: itm, title: "Close the loop", project: id("prj", 9), state: "open" });
  rows.delete(itm);
  hub.set(itm, { kind: "item", id: itm, title: "Close the loop", project: id("prj", 9), state: "closed", task_status: "closed" });
  await E.rowLeft(itm);
  assert.equal(E.entityOf(itm)?.title, "Close the loop");

  // A minute on, the row never came back and the resolver's fresh answer lapsed: what an id-only chip falls back to.
  now += 61_000;
  await E.resolveIds([id("itm", 22)]);
  assert.equal(E.entityOf(itm), undefined, "the resolver's fresh answer lapsed");
  const shown = E.remoteOf(itm);
  assert.equal(shown?.title, "Close the loop", "the chip keeps its title");
  assert.equal(shown?.task_status, "closed", "and says Done");

  // Long past the card's TTL as well: both answers are kept (LRU), not timed out.
  now += 10 * 60_000;
  assert.equal(E.remoteOf(itm)?.task_status, "closed");
});

test("Step C: a resolver read asked before the close, landing after the row-left reads, never brings In progress back", async () => {
  const itm = id("itm", 31);
  hub.set(itm, { kind: "item", id: itm, title: "Race the close", project: id("prj", 9), state: "open", task_status: "in_progress" });

  // A chip drawn before its row synced: its resolver read is held on its way, carrying in_progress.
  const release = holdNext();
  const early = E.resolveIds([itm]);
  await settle();
  const before = calls.length;

  // The row comes, then the task closes and its row leaves: what was asked before is forgotten, and asked anew.
  rows.set(itm, { id: itm, title: "Race the close", project: id("prj", 9), state: "open" });
  rows.delete(itm);
  hub.set(itm, { ...hub.get(itm), state: "closed", task_status: "closed" });
  await E.rowLeft(itm);
  const asked = calls.slice(before);
  assert.equal(asked.length, 1, `a new read, not the one on its way: ${JSON.stringify(asked)}`);
  assert.equal(E.remoteOf(itm)?.task_status, "closed");

  // The early read lands last.
  now += 1_000;
  release();
  await early;
  await settle();
  assert.equal(E.remoteOf(itm)?.task_status, "closed", "the answer asked first never overrides one asked later");
  assert.equal(E.entityOf(itm)?.task_status, "closed", "nor what the resolver keeps");
});

test("a hover card read asked before the close, landing after the row-left read, never brings In progress back", async () => {
  const itm = id("itm", 41);
  hub.set(itm, { kind: "item", id: itm, title: "Hover first", project: id("prj", 9), state: "open", task_status: "in_progress" });

  // A hover prefetch is on its way when the task closes.
  const release = holdNext();
  const prefetch = E.resolveEntityDetail(itm);
  await settle();
  hub.set(itm, { ...hub.get(itm), state: "closed", task_status: "closed" });
  const before = calls.length;
  await E.rowLeft(itm);
  assert.equal(calls.slice(before).length, 1, "the row-left read is a new one, not the prefetch on its way");
  assert.equal(E.entityDetail(itm)?.task_status, "closed");

  now += 1_000;
  release();
  assert.equal((await prefetch)?.task_status, "closed", "the late prefetch answers with the newer kept answer");
  assert.equal(E.entityDetail(itm)?.task_status, "closed");
  assert.equal(E.remoteOf(itm)?.task_status, "closed");
});

test("a row leaving: an ask's chip is asked again without its card; a failed read leaves the card as old as it was", async () => {
  const ask = id("ask", 51);
  rows.set(ask, { id: ask, title: "Pick a name", project: id("prj", 9), state: "open" });
  assert.equal(E.entityOf(ask)?.state, "open");
  rows.delete(ask);
  hub.set(ask, { kind: "ask", id: ask, title: "Pick a name", project: id("prj", 9), state: "answered" });
  let before = calls.length;
  await E.entityLeft(ask, false);
  assert.equal(calls.length - before, 1);
  assert.equal(E.entityOf(ask)?.state, "answered");
  assert.equal(E.entityDetail(ask), undefined, "no card was asked or seeded");

  // A task with a card answer from while it was open; the hub is away when its row leaves.
  const itm = id("itm", 52);
  hub.set(itm, { kind: "item", id: itm, title: "Away close", project: id("prj", 9), state: "open", task_status: "in_progress" });
  await E.resolveEntityDetail(itm);
  rows.set(itm, { id: itm, title: "Away close", project: id("prj", 9), state: "open" });
  rows.delete(itm);
  hub.set(itm, { ...hub.get(itm), state: "closed", task_status: "closed" });
  away = true;
  await E.rowLeft(itm);
  away = false;
  assert.equal(E.entityDetail(itm)?.task_status, "in_progress", "the card keeps its last answer");
  assert.equal(E.entityOf(itm), undefined, "the failed read says nothing");

  // Asked again once the hub is back: the closed answer is newer than the card's, so the chip says Done.
  now += 16_000;
  before = calls.length;
  await E.resolveIds([itm]);
  assert.equal(calls.length - before, 1);
  assert.equal(E.remoteOf(itm)?.task_status, "closed");
});

test("a newer hub `null` wins over an older hover card's answer: a gone ask or page never comes back past the minute", async () => {
  for (const [kind, n] of [["ask", 71], ["page", 72]]) {
    const ent = id(kind === "ask" ? "ask" : "pag", n);
    const was = { kind, id: ent, title: `Old ${kind} title`, project: id("prj", 9), state: "open" };
    // A chip drew it from the copy, and a hover read its card while it was there.
    rows.set(ent, { id: ent, title: was.title, project: was.project, state: "open" });
    E.sawEntity(E.entityOf(ent));
    hub.set(ent, was);
    assert.equal((await E.resolveEntityDetail(ent))?.title, was.title);

    // It goes (removed, or out of the member's sight): its row leaves and the hub leaves it out.
    rows.delete(ent);
    hub.delete(ent);
    await E.entityLeft(ent, false);
    assert.equal(E.entityOf(ent), null, `${kind}: the hub says it does not resolve`);
    assert.equal(E.lastSeen(ent), undefined, `${kind}: what the copy held is forgotten`);
    assert.equal(E.remoteOf(ent), null, `${kind}: the newer null wins over the older card`);

    // A minute on, the resolver's fresh answer lapsed: the card's old answer never stands in for it.
    now += 61_000;
    await E.resolveIds([id("thr", n + 100)]);
    assert.equal(E.entityOf(ent), undefined);
    assert.equal(E.entityDetail(ent)?.title, was.title, `${kind}: the card still keeps its old answer`);
    assert.equal(E.remoteOf(ent), null, `${kind}: still gone`);
    assert.equal(E.chipEntity(ent), undefined, `${kind}: an id-only chip of it stays hidden`);
  }
});

test("a newer hub `null` from a chip's own read wins over a live card for a row the copy never held, past the minute", async () => {
  // Another project's thread and a board post: never a row in the device's copy, so no `entityLeft` and no `lastSeen`.
  for (const [kind, prefix, n] of [["thread", "thr", 75], ["board_post", "bpo", 76]]) {
    const ent = id(prefix, n);
    const was = { kind, id: ent, title: `Live ${kind} title`, project: id("prj", 7), state: "running" };
    hub.set(ent, was);
    // A chip drew it from the hub's answer, then a hover read its card: the card's answer is asked later.
    await E.resolveIds([ent]);
    assert.equal((await E.resolveEntityDetail(ent, Date.now(), true))?.title, was.title);
    assert.equal(E.lastSeen(ent), undefined, `${kind}: the copy never held it`);

    // Past the resolver's minute it is gone (deleted, or sealed away): a chip drawn anew asks, and the hub leaves it out.
    now += 61_000;
    hub.delete(ent);
    assert.equal(E.entityOf(ent), undefined, `${kind}: the resolver's fresh answer lapsed`);
    assert.equal(E.chipEntity(ent)?.title, was.title, `${kind}: until it is asked again, the card is the newest word`);
    await E.resolveIds([ent]);
    assert.equal(E.entityOf(ent), null, `${kind}: the hub says it does not resolve`);
    assert.equal(E.remoteOf(ent), null, `${kind}: the newer null wins over the older card`);
    assert.equal(E.chipEntity(ent), null, `${kind}: the chip is hidden`);

    // A minute on again, the null lapsed too and another chip's answer redraws every chip: the card's live title stays
    // kept but never comes back, as the chip's title or its state.
    now += 61_000;
    await E.resolveIds([id("thr", n + 100)]);
    assert.equal(E.entityOf(ent), undefined);
    assert.equal(E.entityDetail(ent)?.title, was.title, `${kind}: the card still keeps its live answer`);
    assert.equal(E.remoteOf(ent), null, `${kind}: still gone, for the chip's state too`);
    assert.equal(E.chipEntity(ent), undefined, `${kind}: an id-only chip of it stays hidden`);

    // The card's own failed re-read keeps its old answer as old as it was: it never reads as newer than the null.
    away = true;
    await E.resolveEntityDetail(ent, Date.now(), true);
    away = false;
    assert.equal(E.remoteOf(ent), null, `${kind}: a failed card read brings nothing back`);
    assert.equal(E.chipEntity(ent), undefined);
  }
});

test("a card read that only ever failed says nothing: the resolver's answer stands", async () => {
  const thr = id("thr", 73);
  hub.set(thr, { kind: "thread", id: thr, title: "Card away", project: id("prj", 8), state: "running" });
  away = true;
  assert.equal(await E.resolveEntityDetail(thr), null);
  away = false;
  assert.equal(E.entityDetail(thr), null, "kept as no answer, asked 0");
  assert.equal(E.remoteOf(thr), undefined, "not taken as the hub saying it does not resolve");
  await E.resolveIds([thr]);
  now += 61_000;
  assert.equal(E.remoteOf(thr)?.title, "Card away");
});

test("two chips seeing a row leave a task apart: the first waits for the read asked since, and is redrawn closed", async () => {
  const itm = id("itm", 81);
  rows.set(itm, { id: itm, title: "Leave twice", project: id("prj", 9), state: "open" });
  E.sawEntity(E.entityOf(itm));
  rows.delete(itm);
  hub.set(itm, { kind: "item", id: itm, title: "Leave twice", project: id("prj", 9), state: "open", task_status: "in_progress" });

  // Both reads are held, and the hub answers them in the order they were asked.
  const first = holdNext();
  const second = holdNext();
  const before = calls.length;
  let redrawn = null;
  // Words' chips redraw once their own `entityLeft` settles.
  const words = E.entityLeft(itm, true).then(() => (redrawn = E.remoteOf(itm)?.task_status ?? "none"));
  await settle();
  // A task later, a reactive chip sees the same row leave: it forgets the read on its way and asks again.
  hub.set(itm, { ...hub.get(itm), state: "closed", task_status: "closed" });
  const chip = E.entityLeft(itm, true);
  await settle();
  assert.equal(calls.length - before, 2, "the second asks anew");

  first();
  await settle();
  assert.equal(redrawn, null, "the first read, dropped, has not let Words redraw with what was before");
  second();
  await Promise.all([words, chip]);
  assert.equal(redrawn, "closed", "Words' redraw sees the read asked since");
  assert.equal(E.entityOf(itm)?.task_status, "closed");
  assert.equal(E.entityDetail(itm)?.task_status, "closed");
});

test("an id-only chip past the resolver's minute: a closed task and another project's thread keep their titles", async () => {
  // A task the copy held, closed: its row leaves and the hub says how it ended.
  const itm = id("itm", 91);
  rows.set(itm, { id: itm, title: "Held then closed", project: id("prj", 9), state: "open" });
  E.sawEntity(E.entityOf(itm));
  rows.delete(itm);
  hub.set(itm, { kind: "item", id: itm, title: "Held then closed", project: id("prj", 9), state: "closed", task_status: "closed" });
  await E.rowLeft(itm);
  // A thread of another project the copy never held: only the hub ever said what it is.
  const thr = id("thr", 92);
  hub.set(thr, { kind: "thread", id: thr, title: "Elsewhere", project: id("prj", 7), state: "quiet" });
  await E.resolveIds([thr]);
  assert.equal(E.lastSeen(thr), undefined);

  now += 61_000;
  await E.resolveIds([id("thr", 93)]);
  for (const [ent, title] of [[itm, "Held then closed"], [thr, "Elsewhere"]]) {
    assert.equal(E.entityOf(ent), undefined, "the resolver's fresh answer lapsed");
    assert.equal(E.chipEntity(ent)?.title, title, "its title stays");
  }
  assert.equal(E.remoteOf(itm)?.task_status, "closed", "and the closed task says Done");
});

test("the resolver keeps its newest answer past its minute, by when it was asked; a failure leaves it as it was", async () => {
  let t = 1_000;
  const local = id("thr", 3);
  const remote = id("thr", 4);
  let state = "running";
  let fail = false;
  const gates = [];
  const r = I.createResolver({
    local: (kind, i) => (i === local ? { kind, id: i, title: "Here" } : undefined),
    remote: async (ids) => {
      if (fail) throw new Error("away");
      const answer = Object.fromEntries(ids.map((i) => [i, { kind: "thread", id: i, title: "There", state }]));
      if (gates.length) await gates.shift();
      return answer;
    },
    now: () => t,
    ttlMs: 100,
    failTtlMs: 50,
  });
  assert.equal(r.latest(remote), undefined);
  await r.resolve([local, remote]);
  assert.equal(r.latest(local), undefined, "the device's copy is no answer of the hub's");
  const first = r.latest(remote);
  assert.equal(first.entity.state, "running");

  // Lapsed for `peek`, kept for `latest`.
  t = 1_200;
  assert.equal(r.peek(remote), undefined);
  assert.equal(r.latest(remote).entity.state, "running");

  // A read that fails says nothing (not known), holds the id back for a moment, and leaves `latest` as it was.
  fail = true;
  await r.resolve([remote]);
  fail = false;
  assert.equal(r.peek(remote), undefined, "a failure is no answer");
  assert.deepEqual(r.latest(remote), first, "nor does it hide what the hub said before");
  const reads = r.reads;
  await r.resolve([remote]);
  assert.equal(r.reads, reads, "held back: not asked again at once");

  // A read asked before the id was forgotten (held on its way) lands after one asked since: never kept, and it answers
  // with what the read asked since said, so whoever waited on it sees what the id is now.
  let open;
  gates.push(new Promise((g) => (open = g)));
  t = 1_400;
  const early = r.resolve([remote]);
  await settle();
  r.forget(remote);
  assert.equal(r.latest(remote), undefined, "forgetting forgets the newest answer too");
  state = "quiet";
  await r.resolve([remote]);
  assert.equal(r.latest(remote).entity.state, "quiet");
  open();
  assert.equal((await early).get(remote)?.state, "quiet", "the early read answers with the one asked since");
  assert.equal(r.latest(remote).entity.state, "quiet");
  assert.equal(r.peek(remote)?.state, "quiet");
  assert.ok(r.latest(remote).asked > first.asked, "asks are numbered in order");

  r.reset();
  assert.equal(r.latest(remote), undefined);
  assert.equal(r.latest("not an id"), undefined);
});

test("asks are numbered by one count, in the order they are sent", () => {
  const a = I.nextAsk();
  const b = I.nextAsk();
  assert.ok(Number.isInteger(a) && b === a + 1);
});
