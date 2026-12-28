// Foundations F2, the app's half: a View's Data Contract slots. The bridge holds `pill.contract.call` to its shape and
// the mount's caps and always answers one of two shapes; a slot's feed tells `{ seq, kind }` alone. The host holds a
// lease for the version the frame shows (a dirty mount keeps its own, never relabelled with the live row) and drops
// every answer that comes back after its lease was let go: the two-provider swap (A writable -> B read-only -> Kept in
// Pill -> A) never shows a stale row, however late A answers. The Data sources sheet says each slot in labelled
// tokens, never a sentence, and never grants a write the View did not declare.
//
// Since F3 a write is prepared (`view_contract.prepare`), approved on the host's own sheet and committed
// (`view_contract.commit`): the host never sends `view_contract.write` (the hub refuses every one). The writes here are
// approved by a stand-in sheet (`yes`); test/view-contracts-f3.test.mjs holds the sheet itself.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load, loadMany } from "./ts.mjs";
import { fakeClock, flush } from "./sidebar-pages-dom.mjs";
import { FakeChannel } from "./sidebar-pages-port.mjs";
import { asEnglish } from "./i18n-english.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const code = (rel) => asEnglish(readFileSync(resolve(SRC, rel), "utf8"), { tr: "" }).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1");

const B = await load("sidebar-pages/bridge");
const T = await load("sidebar-pages/types");
const C = await load("views/contracts");
const S = await load("views/sources");

const TOKEN = "cd".repeat(16);

function rig(host) {
  const win = {};
  const clock = fakeClock();
  const b = new B.Bridge({ token: TOKEN, source: () => win, host, clock, memberStore: false });
  const ch = new FakeChannel();
  assert.equal(b.handle({ source: win, data: { pill: TOKEN, t: "hello", kit: 1 }, ports: [ch.port2] }), true);
  const say = (data) => ch.port2.onmessage({ data: structuredClone(data) });
  let id = 0;
  const call = (...a) => {
    const n = ++id;
    say({ t: "call", id: n, m: "contract.call", a });
    return n;
  };
  const reply = (n) => ch.port2.sent.find((m) => m.t === "reply" && m.id === n);
  return { b, ch, say, call, reply, clock, sent: ch.port2.sent };
}

/** A host sheet that approves every write at once (F3: the host commits only what its own sheet approved). */
const yes = () => ({ next: () => Promise.resolve("approve"), busy() {}, waiting() {}, done() {} });

/** A promise and its resolver, for an answer the test lets out when it chooses. */
function later() {
  let open;
  const p = new Promise((r) => (open = r));
  return { p, open };
}

// ------------------------------------------------------------------------------------------------ the bridge

test("the bridge: a contract call is checked first, and a bad one is answered invalid without asking the app", async () => {
  const got = [];
  const { call, reply } = rig({ contract: { call: (...a) => (got.push(a), { ok: true, data: { items: [], next: null }, rev: null }) } });
  const bad = [
    ["Tasks", "list"],
    ["tasks", "List"],
    ["tasks", "list", "not an object"],
    ["tasks", "list", [1, 2]],
    ["tasks", "list", { pad: "x".repeat(T.CONTRACT_INPUT_MOST) }],
    ["tasks", "list", {}, { key: "k" }],
    ["tasks", "list", {}, { expectedRev: "r" }],
    ["tasks", "list", {}, { limit: 5 }],
    ["tasks", "set_state", { id: "a" }],
    ["tasks", "set_state", { id: "a" }, { key: "k" }],
    ["tasks", "set_state", { id: "a" }, { expectedRev: "r" }],
    ["tasks", "set_state", { id: "a" }, { key: "", expectedRev: "r" }],
    ["tasks", "set_state", { id: "a" }, { key: "k\u0001", expectedRev: "r" }],
    ["tasks", "set_state", { id: "a" }, { key: "k".repeat(129), expectedRev: "r" }],
    ["tasks", "set_state", { id: "a" }, { key: "k", expectedRev: "r", extra: 1 }],
    [7, "list"],
  ];
  const ids = bad.map((a) => call(...a));
  await flush();
  for (const [i, n] of ids.entries()) assert.deepEqual(reply(n), { t: "reply", id: n, ok: true, value: { ok: false, code: "invalid" } }, JSON.stringify(bad[i]).slice(0, 80));
  assert.deepEqual(got, [], "the app was never asked");
  // Good ones reach the app: a read with no options, a write with both (a revision number is taken as its text).
  const r = call("tasks", "list", { limit: 5 });
  const w = call("tasks", "set_state", { id: "a", state: "done" }, { key: "k1", expectedRev: 4 });
  await flush();
  assert.deepEqual(got, [["tasks", "list", { limit: 5 }, {}], ["tasks", "set_state", { id: "a", state: "done" }, { key: "k1", expectedRev: "4" }]]);
  assert.deepEqual(reply(r).value, { ok: true, data: { items: [], next: null }, rev: null });
  assert.ok(reply(w).ok);
});

test("the bridge: at most four reads at once and one write per slot; the fifth read is told to wait", async () => {
  const held = [];
  const { call, reply } = rig({ contract: { call: () => new Promise((r) => held.push(r)) } });
  const reads = [1, 2, 3, 4].map(() => call("tasks", "list"));
  const fifth = call("tasks", "list");
  await flush();
  assert.deepEqual(reply(fifth).value, { ok: false, code: "rate_limited", retryAfterMs: T.CONTRACT_RETRY_MS });
  assert.equal(T.CONTRACT_READS_MOST, 4);
  const w1 = call("tasks", "set_state", { id: "a" }, { key: "k1", expectedRev: "r1" });
  const w2 = call("tasks", "set_state", { id: "b" }, { key: "k2", expectedRev: "r1" });
  const other = call("deals", "move", { id: "d" }, { key: "k3", expectedRev: "r1" });
  await flush();
  assert.equal(reply(w2).value.code, "rate_limited", "one write under way per slot");
  assert.equal(reply(other), undefined, "another slot's write goes ahead");
  // One read done: room for another.
  held[0]({ ok: true, data: { items: [] }, rev: "x" });
  await flush();
  assert.deepEqual(reply(reads[0]).value, { ok: true, data: { items: [] }, rev: "x" });
  const sixth = call("tasks", "list");
  await flush();
  assert.equal(reply(sixth), undefined, "under way, not refused");
  assert.equal(held.length, 7);
  void w1;
});

test("the bridge: the app's answer is held to the two shapes; a throw is unavailable, never a refusal", async () => {
  const answers = [
    [{ ok: false, code: "conflict" }, { ok: false, code: "conflict" }],
    [{ ok: false, code: "rate_limited", retry_after_ms: 1200 }, { ok: false, code: "rate_limited", retryAfterMs: 1200 }],
    [{ ok: false, code: "SQLITE_BUSY", detail: "secret path" }, { ok: false, code: "unavailable" }],
    [{ ok: true, data: { items: [{ id: "a", rev: "1" }] }, rev: 3, provider: "acme" }, { ok: true, data: { items: [{ id: "a", rev: "1" }] }, rev: "3" }],
    ["nonsense", { ok: false, code: "unavailable" }],
  ];
  let i = 0;
  const { call, reply } = rig({
    contract: {
      call: () => {
        const a = answers[i++];
        if (!a) throw new Error("the hub is away");
        return a[0];
      },
    },
  });
  // One after another: four reads at most are under way at once.
  const ids = [];
  for (let k = 0; k <= answers.length; k++) {
    ids.push(call("tasks", "list"));
    await flush();
  }
  for (const [k, n] of ids.entries()) assert.deepEqual(reply(n).value, k < answers.length ? answers[k][1] : { ok: false, code: "unavailable" });
  assert.ok(ids.every((n) => reply(n).ok), "never a refusal");
  // An app with no contracts: unsupported, still an answer.
  const bare = rig({});
  const n = bare.call("tasks", "list");
  await flush();
  assert.deepEqual(bare.reply(n).value, { ok: false, code: "unsupported" });
});

test("the bridge: a write the app failed on, or answered with neither shape, is unknown_outcome, never unavailable", async () => {
  const answers = [() => "nonsense", () => ({ ok: false, code: "SQLITE_BUSY" }), () => { throw new Error("the line dropped"); }, () => ({ ok: false, code: "conflict" })];
  let i = 0;
  const { call, reply } = rig({ contract: { call: () => answers[i++]() } });
  const ids = [];
  for (let k = 0; k < answers.length; k++) {
    ids.push(call("tasks", "set_state", { id: "a", state: "done" }, { key: `k${k}`, expectedRev: "1" }));
    await flush();
  }
  assert.deepEqual(ids.map((n) => reply(n).value), [
    { ok: false, code: "unknown_outcome" },
    { ok: false, code: "unknown_outcome" },
    { ok: false, code: "unknown_outcome" },
    { ok: false, code: "conflict" },
  ]);
  // A read failing the same way stays unavailable.
  const r = rig({ contract: { call: () => { throw new Error("away"); } } });
  const n = r.call("tasks", "list");
  await flush();
  assert.deepEqual(r.reply(n).value, { ok: false, code: "unavailable" });
  assert.deepEqual(B.contractResult("nonsense", true), { ok: false, code: "unknown_outcome" });
  assert.deepEqual(B.contractResult("nonsense"), { ok: false, code: "unavailable" });
});

test("the bridge: an answer after revoke is never sent; a slot's feed tells { seq, kind } alone, every one, at most eight slots", async () => {
  const pending = later();
  const emits = new Map();
  const stops = [];
  const { b, call, reply, say, sent, clock } = rig({
    contract: {
      call: () => pending.p,
      subscribe: (slot, emit) => (emits.set(slot, emit), () => stops.push(slot)),
    },
  });
  const n = call("tasks", "list");
  say({ t: "sub", id: 100, m: "contract", a: ["tasks"] });
  emits.get("tasks")({ seq: 1, kind: "invalidate", rows: [{ id: "leak" }], provider: "acme" });
  emits.get("tasks")({ seq: 2, kind: "reset" });
  emits.get("tasks")({ seq: 3, kind: "weird" });
  clock.advance(50);
  const events = sent.filter((m) => m.t === "event" && m.id === 100);
  assert.deepEqual(events.map((e) => e.value), [[{ seq: 1, kind: "invalidate" }, { seq: 2, kind: "reset" }, { seq: 3, kind: "reset" }]], "each told, none dropped, nothing else");
  say({ t: "sub", id: 300, m: "contract", a: ["Bad Slot"] });
  assert.equal(sent.at(-1).value.error.code, "bad_args");
  // Eight slots at most.
  for (let i = 0; i < 9; i++) say({ t: "sub", id: 200 + i, m: "contract", a: [`s${i}`] });
  assert.equal(sent.filter((m) => m.t === "event" && m.value?.error?.code === "too_many_feeds").length, 2, "the 8th and 9th of nine more (one already open)");
  // Revoked, then the read answers: nothing more is sent, and every feed is let go.
  b.revoke();
  pending.open({ ok: true, data: { items: [{ id: "stale" }] }, rev: null });
  await flush();
  assert.equal(reply(n), undefined, "a late answer never reaches the frame");
  assert.ok(stops.includes("tasks"));
});

// ------------------------------------------------------------------------------------------------ the host's lease

/**
 * The hub's side, as the host's lease reads it: per slot a source, answered when the test says. A write is prepared
 * (host_confirm, unless `answer` says otherwise for `view_contract.prepare`) and run at its commit (`answer("commit",
 * the prepare's args)`, else taken). `view_contract.write` refuses, as the hub's does, and is counted.
 */
function hub() {
  const state = { lease: 0, gen: new Map([["tasks", 1]]), reads: [], opens: [], closes: [], answer: null, live: new Set(), intent: 0, intents: new Map(), writes: 0 };
  const heard = new Set();
  return {
    state,
    read: async (name, args) => {
      state.reads.push({ name, args });
      if (name === "view_contract.open") {
        state.opens.push(args);
        const lease = `lease-${++state.lease}`;
        state.live.add(lease);
        return { lease, generation: 1, slots: [...state.gen].map(([slot, generation]) => ({ slot, contract: "work.items@1", mode: "read_write", bound: true, generation })) };
      }
      if (name === "view_contract.close") {
        state.closes.push(args.lease);
        state.live.delete(args.lease);
        return { closed: true };
      }
      if (name === "view_contract.write") {
        state.writes++;
        return { ok: false, code: "confirmation_required" };
      }
      // A lease the hub no longer holds: said so to the host alone (`lease_gone`), never to the View.
      if (!state.live.has(args.lease)) return { ok: false, code: "unavailable", lease_gone: true };
      if (name === "view_contract.prepare") {
        const own = state.answer?.(name, args);
        if (own !== undefined) return own;
        const intent = `vci_${++state.intent}`;
        state.intents.set(intent, args);
        return { ok: true, intent, decision: "host_confirm", effect: "write", before: { id: args.input.id ?? "new", rev: "1" }, after: { id: args.input.id ?? "new", rev: "1", ...args.input }, expires_at: Date.now() + 60_000 };
      }
      if (name === "view_contract.commit") {
        const p = state.intents.get(args.intent);
        if (!p) return { ok: false, code: "unavailable" };
        state.intents.delete(args.intent);
        if (args.decision !== "approve") return { ok: false, code: "denied" };
        const own = state.answer?.("commit", p);
        return own !== undefined ? own : { ok: true, data: { id: p.input.id ?? "new", rev: "2" }, rev: "2" };
      }
      return state.answer ? state.answer(name, args) : { ok: true, data: { items: [] }, rev: null };
    },
    onChanged: (fn) => (heard.add(fn), () => heard.delete(fn)),
    /** The hub moves a slot to a new source: its leases go, and every device is told. */
    rebind(slot, seq) {
      state.gen.set(slot, (state.gen.get(slot) ?? 0) + 1);
      state.live.clear();
      for (const fn of [...heard]) fn({ page: "spg_1", slot, seq, kind: "reset", generation: state.gen.get(slot) });
    },
    tell(change) {
      for (const fn of [...heard]) fn(change);
    },
    get listening() {
      return heard.size;
    },
  };
}

test("the lease: opened for the mounted version, every call under it, let go and opened again as the version moves on", async () => {
  const h = hub();
  let version = 2;
  const c = C.makeContracts({ page: () => "spg_1", version: () => version, read: h.read, onChanged: h.onChanged, mutation: yes });
  c.prime();
  await flush();
  assert.deepEqual(h.state.opens, [{ page: "spg_1", version: 2 }]);
  assert.equal(c.lease, "lease-1");
  await c.call("tasks", "list", { limit: 5 }, {});
  assert.deepEqual(await c.call("tasks", "set_state", { id: "a", state: "done" }, { key: "k1", expectedRev: "r1" }), { ok: true, data: { id: "a", rev: "2" }, rev: "2" });
  const calls = h.state.reads.filter((r) => /^view_contract\.(read|write|prepare|commit)$/.test(r.name));
  assert.deepEqual(calls.map((r) => [r.name, r.args]), [
    ["view_contract.read", { lease: "lease-1", slot: "tasks", op: "list", input: { limit: 5 } }],
    ["view_contract.prepare", { lease: "lease-1", slot: "tasks", op: "set_state", input: { id: "a", state: "done" }, key: "k1", expected_rev: "r1" }],
    ["view_contract.commit", { lease: "lease-1", intent: "vci_1", decision: "approve" }],
  ]);
  assert.equal(h.state.writes, 0, "the host never sends view_contract.write");
  // A new version shown: the old lease is let go, a new one opened for it.
  version = 3;
  await c.call("tasks", "list", {}, {});
  assert.deepEqual(h.state.opens.map((o) => o.version), [2, 3]);
  assert.deepEqual(h.state.closes, ["lease-1"]);
  assert.equal(c.lease, "lease-2");
  // Closed: the lease is let go, nothing more is heard or answered.
  c.close();
  await flush();
  assert.deepEqual(h.state.closes, ["lease-1", "lease-2"]);
  assert.equal(h.listening, 0);
  assert.deepEqual(await c.call("tasks", "list", {}, {}), { ok: false, code: "unavailable" });
});

test("the lease: an invalidation is told and keeps the lease; a reset, an unavailable or a new generation lets it go", async () => {
  const h = hub();
  const c = C.makeContracts({ page: () => "spg_1", version: () => 1, read: h.read, onChanged: h.onChanged });
  const got = [];
  const stop = c.subscribe("tasks", (e) => got.push(e));
  c.prime();
  await flush();
  h.tell({ page: "spg_1", slot: "tasks", seq: 1, kind: "invalidate", generation: 1 });
  assert.equal(c.lease, "lease-1", "same generation: kept");
  h.tell({ page: "spg_other", slot: "tasks", seq: 9, kind: "reset", generation: 5 });
  assert.equal(c.lease, "lease-1", "another View's change is not this one's");
  h.tell({ page: "spg_1", slot: "tasks", seq: 2, kind: "invalidate", generation: 2 });
  assert.equal(c.lease, null, "a generation the lease was not given: let go");
  await c.call("tasks", "list", {}, {});
  h.tell({ page: "spg_1", slot: "tasks", seq: 3, kind: "unavailable", generation: 1 });
  assert.equal(c.lease, null);
  assert.deepEqual(got, [{ seq: 1, kind: "invalidate" }, { seq: 2, kind: "invalidate" }, { seq: 3, kind: "unavailable" }], "{ seq, kind } alone");
  stop();
  h.tell({ page: "spg_1", slot: "tasks", seq: 4, kind: "invalidate", generation: 1 });
  assert.equal(got.length, 3);
  c.close();
});

test("the two-provider swap: A (writable) -> B (read-only) -> Kept in Pill -> A, one frame, and A's late answer is never shown", async () => {
  const h = hub();
  // What each source holds, and in what order it lists: B lists the other way round, and refuses writes.
  const sources = {
    A: { items: [{ id: "a1", rev: "1", title: "From A", state: "open" }], writable: true },
    B: { items: [{ id: "b2", rev: "1", title: "From B two" }, { id: "b1", rev: "1", title: "From B one" }], writable: false },
    K: { items: [{ id: "k1", rev: "1", title: "Kept" }], writable: true },
  };
  let bound = "A";
  const slow = later();
  let delayA = false;
  h.state.answer = (name, args) => {
    const src = sources[bound];
    // A read-only source refuses at prepare; a writable one is prepared as the hub does, and runs at its commit.
    if (name === "view_contract.prepare") return src.writable ? undefined : { ok: false, code: "denied" };
    if (name === "commit") return { ok: true, data: { ...src.items[0], state: args.input.state, rev: "2" }, rev: "2" };
    const answer = { ok: true, data: { items: src.items, next: null }, rev: null };
    return delayA && bound === "A" ? slow.p.then(() => answer) : answer;
  };
  const c = C.makeContracts({ page: () => "spg_1", version: () => 7, read: h.read, onChanged: h.onChanged, mutation: yes });
  const events = [];
  c.subscribe("tasks", (e) => events.push(e.kind));
  const titles = (r) => (r.ok ? r.data.items.map((i) => i.title) : r.code);

  assert.deepEqual(titles(await c.call("tasks", "list", {}, {})), ["From A"]);
  assert.equal((await c.call("tasks", "set_state", { id: "a1", state: "done" }, { key: "w1", expectedRev: "1" })).ok, true, "A takes a write");

  // A read of A is under way when the member rebinds the slot to B.
  delayA = true;
  const stale = c.call("tasks", "list", {}, {});
  await flush();
  bound = "B";
  h.rebind("tasks", 10);
  slow.open();
  assert.deepEqual(await stale, { ok: false, code: "unavailable" }, "A's late rows are dropped, never shown under B");
  assert.deepEqual(titles(await c.call("tasks", "list", {}, {})), ["From B two", "From B one"]);
  assert.equal((await c.call("tasks", "set_state", { id: "b1", state: "done" }, { key: "w2", expectedRev: "1" })).code, "denied", "B is read-only");

  bound = "K";
  h.rebind("tasks", 11);
  assert.deepEqual(titles(await c.call("tasks", "list", {}, {})), ["Kept"], "no bleed from B");

  bound = "A";
  delayA = false;
  h.rebind("tasks", 12);
  assert.deepEqual(titles(await c.call("tasks", "list", {}, {})), ["From A"]);

  assert.deepEqual(events, ["reset", "reset", "reset"], "the View told to read again at each swap");
  assert.deepEqual(h.state.opens.map((o) => o.version), [7, 7, 7, 7], "the same mounted version throughout: one frame, one bundle");
  assert.equal(new Set(h.state.reads.filter((r) => r.args?.lease).map((r) => r.args.lease)).size, 4, "a lease per binding");
  assert.equal(h.state.writes, 0, "never view_contract.write");
  c.close();
});

test("the lease: an open answered after the lease was let go is closed at once, never used", async () => {
  const h = hub();
  const gate = later();
  const read = async (name, args) => (name === "view_contract.open" ? gate.p.then(() => h.read(name, args)) : h.read(name, args));
  const c = C.makeContracts({ page: () => "spg_1", version: () => 1, read, onChanged: h.onChanged });
  const call = c.call("tasks", "list", {}, {});
  c.close();
  gate.open();
  assert.deepEqual(await call, { ok: false, code: "unavailable" });
  await flush();
  assert.deepEqual(h.state.closes, ["lease-1"], "the lease the hub gave meanwhile is let go");
  assert.equal(c.lease, null);
});

test("the lease: the hub no longer knowing it (unavailable) lets it go, and the next call opens another", async () => {
  const h = hub();
  const c = C.makeContracts({ page: () => "spg_1", version: () => 1, read: h.read, onChanged: h.onChanged });
  await c.call("tasks", "list", {}, {});
  h.state.live.clear();
  assert.deepEqual(await c.call("tasks", "list", {}, {}), { ok: false, code: "unavailable" });
  assert.equal(c.lease, null);
  assert.equal((await c.call("tasks", "list", {}, {})).ok, true);
  assert.equal(c.lease, "lease-2");
  c.close();
});

test("the lease: an unbound optional slot answers unavailable and keeps the lease; its bound sibling's read is answered", async () => {
  const h = hub();
  const slow = later();
  h.state.answer = (name, args) => {
    if (args.slot === "notes") return { ok: false, code: "unavailable" };
    return slow.p.then(() => ({ ok: true, data: { items: [{ id: "t1", rev: "1" }], next: null }, rev: "g1", provider: "acme" }));
  };
  const c = C.makeContracts({ page: () => "spg_1", version: () => 1, read: h.read, onChanged: h.onChanged });
  c.prime();
  await flush();
  const sibling = c.call("tasks", "list", {}, {});
  await flush();
  assert.deepEqual(await c.call("notes", "list", {}, {}), { ok: false, code: "unavailable" });
  assert.equal(c.lease, "lease-1", "one slot left unbound never lets the lease go");
  slow.open();
  assert.deepEqual(await sibling, { ok: true, data: { items: [{ id: "t1", rev: "1" }], next: null }, rev: "g1" }, "the bound slot's rows, and nothing the View is not told");
  await c.call("notes", "list", {}, {});
  assert.deepEqual(h.state.opens.length, 1, "no churn: one open");
  assert.deepEqual(h.state.closes, []);
  // The hub saying the lease itself is gone: let go, never shown to the View.
  h.state.live.clear();
  const gone = await c.call("tasks", "list", {}, {});
  assert.deepEqual(gone, { ok: false, code: "unavailable" });
  assert.ok(!("lease_gone" in gone), "a host-only mark never reaches the frame");
  assert.equal(c.lease, null);
  c.close();
});

test("the lease: a write sent and lost (the line failed, or its lease went meanwhile) is unknown_outcome; a read is unavailable", async () => {
  const h = hub();
  const slow = later();
  let fail = false;
  // The commit of the write keyed `slow`, held until the test lets it out.
  const slowIntents = new Set();
  const read = async (name, args) => {
    if (fail && (name === "view_contract.commit" || name === "view_contract.read")) throw new Error("the line dropped");
    if (name === "view_contract.commit" && slowIntents.has(args.intent)) return slow.p.then(() => h.read(name, args));
    const got = await h.read(name, args);
    if (name === "view_contract.prepare" && args.key === "slow") slowIntents.add(got.intent);
    return got;
  };
  const c = C.makeContracts({ page: () => "spg_1", version: () => 1, read, onChanged: h.onChanged, mutation: yes });
  c.prime();
  await flush();
  fail = true;
  assert.deepEqual(await c.call("tasks", "set_state", { id: "a", state: "done" }, { key: "k1", expectedRev: "1" }), { ok: false, code: "unknown_outcome" });
  assert.deepEqual(await c.call("tasks", "list", {}, {}), { ok: false, code: "unavailable" });
  fail = false;
  const write = c.call("tasks", "set_state", { id: "a", state: "done" }, { key: "slow", expectedRev: "1" });
  await flush();
  h.rebind("tasks", 5);
  slow.open();
  assert.deepEqual(await write, { ok: false, code: "unknown_outcome" }, "its lease went while it was out: maybe taken");
  c.close();
  assert.deepEqual(await c.call("tasks", "set_state", { id: "a", state: "done" }, { key: "k2", expectedRev: "1" }), { ok: false, code: "unavailable" }, "never sent: not done");
  assert.equal(h.state.writes, 0);
  assert.ok(!h.state.reads.some((r) => r.name === "view_contract.write"), "the host never sends view_contract.write");
});

test("the lease: the line opening again lets the lease go and tells every slot followed { seq: 0, kind: reset }", async () => {
  const h = hub();
  const opened = new Set();
  const c = C.makeContracts({ page: () => "spg_1", version: () => 1, read: h.read, onChanged: h.onChanged, onLineOpen: (fn) => (opened.add(fn), () => opened.delete(fn)) });
  const got = [];
  c.subscribe("tasks", (e) => got.push(["tasks", e]));
  c.subscribe("notes", (e) => got.push(["notes", e]));
  await c.call("tasks", "list", {}, {});
  assert.equal(c.lease, "lease-1");
  for (const fn of [...opened]) fn();
  await flush();
  assert.equal(c.lease, null, "what was missed while away is never told: read afresh");
  assert.deepEqual(h.state.closes, ["lease-1"]);
  assert.deepEqual(got, [["tasks", { seq: 0, kind: "reset" }], ["notes", { seq: 0, kind: "reset" }]]);
  assert.equal((await c.call("tasks", "list", {}, {})).ok, true);
  assert.equal(c.lease, "lease-2");
  c.close();
  assert.equal(opened.size, 0, "closed: the line is heard no more");
});

test("a hub that does not offer slots: every call is unavailable, and nothing is opened, sent, shown or heard", async () => {
  const h = hub();
  const opened = new Set();
  const shown = [];
  const mutation = (c) => (shown.push(c), yes(c));
  const c = C.makeContracts({ page: () => "spg_1", version: () => 1, enabled: () => false, read: h.read, onChanged: h.onChanged, onLineOpen: (fn) => (opened.add(fn), () => opened.delete(fn)), mutation });
  const got = [];
  const stop = c.subscribe("tasks", (e) => got.push(e));
  c.prime();
  assert.deepEqual(await c.call("tasks", "list", {}, {}), { ok: false, code: "unavailable" });
  assert.deepEqual(await c.call("tasks", "set_state", { id: "a", state: "done" }, { key: "k1", expectedRev: "1" }), { ok: false, code: "unavailable" });
  await flush();
  assert.deepEqual(h.state.reads, [], "not one view_contract.* read");
  assert.deepEqual([c.lease, h.listening, opened.size, shown.length, got.length], [null, 0, 0, 0, 0]);
  stop();
  c.close();
});

test("offered, taken back, offered again: the lease and its sheet are let go, the View's slots are kept and read again", async () => {
  const h = hub();
  const opened = new Set();
  // The welcome comes after the View has mounted from its kept copy: off at first.
  let on = false;
  let done = 0;
  const mutation = () => ({ next: () => new Promise(() => {}), busy() {}, waiting() {}, done: () => void done++ });
  const c = C.makeContracts({ page: () => "spg_1", version: () => 1, enabled: () => on, read: h.read, onChanged: h.onChanged, onLineOpen: (fn) => (opened.add(fn), () => opened.delete(fn)), mutation });
  const got = [];
  const stop = c.subscribe("tasks", (e) => got.push(e));
  assert.equal(h.listening, 0);
  on = true;
  c.prime();
  await flush();
  assert.equal(c.lease, "lease-1");
  assert.deepEqual([h.listening, opened.size], [1, 1], "heard from now on");
  assert.deepEqual(got.splice(0), [{ seq: 0, kind: "reset" }], "read again: what it was answered before was unavailable");
  h.tell({ page: "spg_1", slot: "tasks", seq: 1, kind: "invalidate", generation: 1 });
  assert.deepEqual(got.splice(0), [{ seq: 1, kind: "invalidate" }]);
  c.prime();
  await flush();
  assert.deepEqual([h.state.opens.length, got.length], [1, 0], "primed again: the same lease, nothing told twice");
  // A write's sheet is open as the word is taken back.
  const write = c.call("tasks", "set_state", { id: "a", state: "done" }, { key: "k1", expectedRev: "1" });
  await flush();
  on = false;
  c.drop();
  assert.deepEqual(await write, { ok: false, code: "unavailable" }, "never approved: not done");
  assert.equal(done, 1, "its sheet is taken down");
  await flush();
  assert.deepEqual([c.lease, h.state.closes, h.listening, opened.size], [null, ["lease-1"], 0, 0]);
  const sent = h.state.reads.length;
  assert.deepEqual(await c.call("tasks", "list", {}, {}), { ok: false, code: "unavailable" });
  c.prime();
  await flush();
  assert.equal(h.state.reads.length, sent, "nothing more is sent");
  // Never for good, as `close` is.
  on = true;
  c.prime();
  await flush();
  assert.equal(c.lease, "lease-2");
  assert.deepEqual(got.splice(0), [{ seq: 0, kind: "reset" }]);
  assert.equal((await c.call("tasks", "list", {}, {})).ok, true);
  stop();
  c.close();
  c.drop();
  on = true;
  c.prime();
  await flush();
  assert.deepEqual([c.lease, h.listening, opened.size], [null, 0, 0], "closed stays closed");
});

test("the lease: taken back while it is being opened, it is let go as it comes", async () => {
  const h = hub();
  let on = true;
  let release;
  const read = async (name, args) => {
    if (name === "view_contract.open") await new Promise((r) => (release = r));
    return h.read(name, args);
  };
  const c = C.makeContracts({ page: () => "spg_1", version: () => 1, enabled: () => on, read, onChanged: h.onChanged });
  const answer = c.call("tasks", "list", {}, {});
  await flush();
  on = false;
  c.drop();
  release();
  assert.deepEqual(await answer, { ok: false, code: "unavailable" });
  await flush();
  assert.deepEqual([c.lease, h.state.closes], [null, ["lease-1"]]);
  assert.ok(!h.state.reads.some((r) => r.name === "view_contract.read"));
  c.close();
});

// ------------------------------------------------------------------------------------------------ the dirty mount

test("the host is told the version the frame shows: a dirty mount is never relabelled with the live row", async () => {
  const screen = code("views/ViewScreen.tsx");
  assert.match(screen, /view: \(\) => \(\{ id: v\(\)\.id, version: mounted \|\| v\(\)\.version \}\)/, "makeHost is given the mounted version");
  assert.doesNotMatch(screen, /view: \(\) => \(\{ id: v\(\)\.id, version: v\(\)\.version \}\)/);
  // On the wire: mounted v2 held dirty while v3 is live; every call and the lease name v2.
  globalThis.__f2Host = { reads: [] };
  const [H] = await loadMany(["views/viewHost"], {
    "../sync": "const read = async (name, args) => (globalThis.__f2Host.reads.push({ name, args }), name === \"view_contract.open\" ? { lease: \"L\", generation: 1, slots: [] } : { ok: true, data: null, rev: null }); const send = () => ({ answer: Promise.resolve({ ok: true }) }); const the = () => ({ onViewContractChanged: () => () => {}, onSidebarPageStoreChanged: () => () => {} });",
    "../kit/Toast": "const toast = () => {};",
    "../files/download": "const saveFileData = () => {};",
  });
  let mounted = 2;
  const live = 3;
  let stopAll = () => {};
  let ctl = null;
  const host = H.makeHost({
    view: () => ({ id: "spg_1", version: mounted || live }),
    route: { get: () => ({}), set() {}, subscribe: () => () => {} },
    menu: async () => null,
    confirm: async () => false,
    select: async () => null,
    open() {},
    onStop: (s) => (stopAll = s),
    onContracts: (c) => (ctl = c),
  });
  await host.call("wiki.read", { slug: "x" });
  ctl.prime();
  await flush();
  await host.contract.call("tasks", "list", {}, {});
  const r = globalThis.__f2Host.reads;
  assert.equal(r.find((x) => x.name === "sidebar_page.call").args.version, 2);
  assert.deepEqual(r.find((x) => x.name === "view_contract.open").args, { page: "spg_1", version: 2 });
  // The newer version shown at last: the lease moves on to it.
  mounted = 3;
  await host.contract.call("tasks", "list", {}, {});
  assert.deepEqual(r.filter((x) => x.name === "view_contract.open").map((x) => x.args.version), [2, 3]);
  stopAll();
  await flush();
  assert.ok(r.some((x) => x.name === "view_contract.close"), "let go with the View");
  // A hub that does not offer slots (`contractsEnabled`): the View's own calls reach nothing.
  r.length = 0;
  const off = H.makeHost({
    view: () => ({ id: "spg_1", version: 1 }),
    route: { get: () => ({}), set() {}, subscribe: () => () => {} },
    menu: async () => null,
    confirm: async () => false,
    select: async () => null,
    open() {},
    contractsEnabled: () => false,
  });
  assert.deepEqual(await off.contract.call("tasks", "list", {}, {}), { ok: false, code: "unavailable" });
  off.contract.subscribe("tasks", () => {})();
  assert.deepEqual(r, []);
});

test("the screen: a host fault is warned to the console alone; Data sources shows only for a View with slots, on a hub that offers it", () => {
  const screen = code("views/ViewScreen.tsx");
  const host = /if \(f\.kind === "host"\) \{([\s\S]*?)\n\s*\}/.exec(screen);
  assert.ok(host, "the host branch");
  assert.match(host[1], /console\.warn\("\[view\] sandbox host fault:", f\.detail\)/);
  assert.doesNotMatch(host[1], /reportError/, "never told against the View");
  assert.match(screen, /dataSources\(\) && v\(\)\.contracts\.length \? \[\{ value: "sources", label: "Data sources"/);
  assert.match(screen, /<DataSourcesSheet open view=\{v\(\)\}/);
  assert.match(screen, /contracts\?\.prime\(\)/, "the lease opened as a View with slots mounts");
});

// ------------------------------------------------------------------------------------------------ the sheet's words

const ANSWER = {
  page: "spg_1",
  catalog_digest: "sha256:abc",
  slots: [
    { slot: "tasks", contract: "work.items@1", declared_mode: "read_write", optional: false, fallback: "project_store", bound: { choice: "c1", source: "kept_in_pill", label: "Kept in Pill", mode: "read_write", generation: 3 }, choices: [{ choice: "c1", source: "kept_in_pill", label: "Kept in Pill", modes: ["read_only", "read_write"] }, { choice: "c2", source: "integration", label: "Linear · Acme", modes: ["read_only"] }] },
    { slot: "findings", contract: "security.findings@1", declared_mode: "read_only", optional: true, fallback: "none", bound: { choice: "c3", source: "integration", label: "Scanner", mode: "read_only", generation: 1 }, choices: [{ choice: "c3", source: "integration", label: "Scanner", modes: ["read_only", "read_write"] }] },
    { slot: "ledger", contract: "accounting.ledger@1", declared_mode: "read_only", optional: false, fallback: "none", bound: null, choices: [] },
    { slot: "", contract: "x" },
    { slot: "junk", contract: "work.items@1", choices: [{ choice: "c9", source: "ftp", label: "x", modes: ["read_only"] }, { choice: "c8", source: "kept_in_pill", label: "y", modes: [] }] },
  ],
};

test("the sheet: each slot in labelled tokens, never a sentence; only modes the source allows and the View declares", () => {
  const slots = S.slotsOf(ANSWER);
  assert.deepEqual(slots.map((s) => s.slot), ["tasks", "findings", "ledger", "junk"]);
  assert.deepEqual(slots[3].choices, [], "an unknown source or one with no mode is never offered");
  const facts = slots.map(S.slotFacts);
  assert.deepEqual(facts[0], [{ k: "Contract", v: "work.items@1" }, { k: "Source", v: "Kept in Pill" }, { k: "Mode", v: "Read & write" }, { k: "Required", v: "Bound" }]);
  assert.deepEqual(facts[1].slice(1), [{ k: "Source", v: "Scanner" }, { k: "Mode", v: "Read-only" }, { k: "Optional", v: "Bound" }]);
  assert.deepEqual(facts[2].slice(1), [{ k: "Source", v: "Unbound" }, { k: "Mode", v: "Read-only" }, { k: "Required", v: "Unbound" }]);
  for (const f of facts.flat()) {
    assert.ok(!/[.!?]$/.test(f.v) && f.v.split(" ").length <= 4, `a token, not a sentence: ${f.k} · ${f.v}`);
  }
  // A read-only View is never given a write, whatever its source allows; a narrower source says so.
  const [tasks, findings] = slots;
  assert.deepEqual(S.modesOffered(findings, findings.choices[0]), ["read_only"]);
  assert.equal(S.modeFor(findings, findings.choices[0], "read_write"), "read_only");
  assert.deepEqual(S.modesOffered(tasks, tasks.choices[1]), ["read_only"]);
  assert.equal(S.modeFor(tasks, tasks.choices[1]), "read_only", "a read-only connection binds read-only, said on screen");
  assert.equal(S.modeFor(tasks, tasks.choices[0]), "read_write", "the mode it holds now");
  assert.equal(S.modeFor(tasks, tasks.choices[0], "read_only"), "read_only", "as asked");
  assert.ok(S.isBound(tasks, tasks.choices[0]) && !S.isBound(tasks, tasks.choices[1]));
  assert.equal(tasks.bound.choice, "c1");
  // Matched by the opaque choice, never by its words: a source of the same name is not the one bound.
  const twin = { ...tasks.choices[0], choice: "c7" };
  assert.ok(!S.isBound(tasks, twin), "the same label, another choice");
  assert.ok(!S.isBound({ ...tasks, bound: { ...tasks.bound, choice: "" } }, tasks.choices[0]), "a hub that names no choice binds none on screen");
  assert.equal(S.sourceWord("kept_in_pill"), "Kept in Pill");
  assert.equal(S.refusalWords(new Error("refused for spg_01ABCDEF and lea_9 now")), "Refused for and now");
  assert.equal(S.refusalWords(""), "Not changed");
});

test("the sheet's file: drawn as the View's other sheets, its words tokens, no status dot and no sentence", () => {
  const sheet = code("views/DataSourcesSheet.tsx");
  for (const part of ["<Sheet", "vw-sheet", "vw-card", "vw-ledger", "vw-lrow", "<Seg", "view_contract.bindings_list", "view_contract.bind", "view_contract.unbind"]) assert.ok(sheet.includes(part), part);
  assert.doesNotMatch(sheet, /dot\b|status-dot|•/, "no status dot");
  // Every string in its markup is a word or two: a label, never a sentence.
  const words = [...sheet.matchAll(/>\s*([A-Z][^<>{}]*?)\s*</g)].map((m) => m[1]);
  for (const w of words) assert.ok(!/[.!?]$/.test(w) && w.split(" ").length <= 3, w);
});

test("a synced View row carries its Data Contract slots, held to their shape", async () => {
  const M = await load("views/model");
  const v = M.viewOf({
    id: "spg_a",
    contracts: [
      { slot: "tasks", contract: "work.items@1", mode: "read_write", fallback: "project_store" },
      { slot: "ledger", contract: "accounting.ledger@1", optional: true },
      { slot: "", contract: "x@1" },
      { slot: "odd", contract: "work.items@1", mode: "write_everything", fallback: "the_cloud" },
    ],
  });
  assert.deepEqual(v.contracts, [
    { slot: "tasks", contract: "work.items@1", mode: "read_write", optional: false, fallback: "project_store" },
    { slot: "ledger", contract: "accounting.ledger@1", mode: "read_only", optional: true, fallback: null },
    { slot: "odd", contract: "work.items@1", mode: "read_only", optional: false, fallback: null },
  ]);
  assert.deepEqual(M.viewOf({ id: "spg_b" }).contracts, [], "most Views declare none");
});
