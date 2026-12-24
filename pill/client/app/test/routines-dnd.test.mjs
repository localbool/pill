// Wave C's pure parts, with no page: ranks the client hands out when a row is
// dropped (as `crates/proto/src/rank.rs` makes them), where a routine's runs
// go and how often it runs as its form reads and writes them, a routine's run
// listed only when the record says so, and the references a drag carries.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const { isRank, firstRank, rankBetween, rankAt } = await load("shell/rank");
const { targetOf, targetArgs, targetReady, targetWords, scheduleOf, whenOf, clockText, minutesOf, WORKDAYS } = await load("runs/target");
const { canMessageThread, listedThread, LISTED_BY } = await load("thread/messageable");
const { readRefPayload, refPayload, refIcon, REF_MIME, PILL_MIME_PREFIX } = await load("attach/format");

test("ranks read as the record reads them", () => {
  assert.equal(firstRank(), "Uzzzzz", "half the largest six digits, as Rank::first");
  assert.equal(isRank("V00000"), true);
  assert.equal(isRank("V000001"), true);
  assert.equal(isRank("abc"), false);
  assert.equal(isRank("V0000-"), false);
  assert.equal(isRank("V000000"), false, "a fraction never ends in zero");
  assert.equal(isRank(null), false);
});

test("adding at either end keeps the rank short", () => {
  let rank = firstRank();
  for (let i = 0; i < 1000; i++) {
    const next = rankBetween(rank, null);
    assert.ok(next > rank);
    rank = next;
  }
  assert.equal(rank.length, 6);
  rank = firstRank();
  for (let i = 0; i < 1000; i++) {
    const next = rankBetween(null, rank);
    assert.ok(next < rank);
    rank = next;
  }
  assert.equal(rank.length, 6);
});

test("there is always room between two neighbours", () => {
  let [low, high] = [firstRank(), rankBetween(firstRank(), null)];
  for (let i = 0; i < 200; i++) {
    const mid = rankBetween(low, high);
    assert.ok(low < mid && mid < high, `${low} < ${mid} < ${high}`);
    assert.ok(isRank(mid), mid);
    if (i % 2) low = mid;
    else high = mid;
  }
  // Neighbours out of order: the later one is ignored.
  const after = rankBetween("V00001", "V00000");
  assert.ok(after > "V00001");
});

test("a dropped row takes a rank between its new neighbours", () => {
  const ranks = { a: "V00000", b: "V00001", c: "V00002" };
  const rankOf = (id) => ranks[id] ?? null;
  const order = ["a", "b", "c"];
  const first = rankAt(order, "c", 0, rankOf);
  assert.ok(first < "V00000", "c to the top");
  const middle = rankAt(order, "a", 1, rankOf);
  assert.ok(middle > "V00001" && middle < "V00002", "a between b and c");
  const last = rankAt(order, "a", 9, rankOf);
  assert.ok(last > "V00002", "a past the end");
  // Rows with no rank yet count as open.
  assert.ok(isRank(rankAt(["x", "y"], "y", 0, () => null)));
  assert.ok(rankAt(["x", "a"], "x", 1, rankOf) > "V00000", "below a placed row, past an unplaced one");
});

test("a routine's target reads the older named thread and the new `to`", () => {
  assert.equal(targetOf({ kind: "assist" }), null, "a routine that does not turn has none");
  assert.deepEqual(targetOf({ kind: "turn", text: "x" }), { kind: "new_thread" });
  assert.deepEqual(targetOf({ kind: "turn", text: "x", thread: "thr_1" }), { kind: "thread", thread: "thr_1" }, "a thread named the older way");
  assert.deepEqual(targetOf({ kind: "turn", to: { kind: "same_thread" } }), { kind: "same_thread" });
  assert.deepEqual(targetOf({ kind: "turn", to: { kind: "same_task", outcome: "out_1" } }), { kind: "same_task", outcome: "out_1" });
  assert.deepEqual(targetOf({ kind: "turn", to: { kind: "task", item: "itm_1" } }), { kind: "task", item: "itm_1" });
  assert.deepEqual(targetOf({ kind: "turn", to: { kind: "nonsense" } }), { kind: "new_thread" });
});

test("a target is sent as `RoutineTarget` takes it", () => {
  assert.deepEqual(targetArgs({ kind: "new_thread" }), { kind: "new_thread" });
  assert.deepEqual(targetArgs({ kind: "thread", thread: "thr_1", item: "itm_x" }), { kind: "thread", thread: "thr_1" });
  assert.deepEqual(targetArgs({ kind: "task", item: "itm_1" }), { kind: "task", item: "itm_1" });
  assert.deepEqual(targetArgs({ kind: "new_task" }), { kind: "new_task" });
  assert.deepEqual(targetArgs({ kind: "same_task", outcome: "out_1" }), { kind: "same_task", outcome: "out_1" });
  assert.equal(targetReady({ kind: "thread" }), false, "a thread target names its thread");
  assert.equal(targetReady({ kind: "task" }), false, "a task target names its task");
  assert.equal(targetReady({ kind: "new_task" }), true);
  const names = (id) => ({ thr_1: "Weekly review", out_1: "Launch", itm_1: "Check terms" })[id] ?? "";
  assert.equal(targetWords({ kind: "new_thread" }, false, names), "A new thread");
  assert.equal(targetWords({ kind: "new_thread" }, true, names), "A new discussion");
  assert.equal(targetWords({ kind: "same_thread" }, false, names), "The same thread");
  assert.equal(targetWords({ kind: "thread", thread: "thr_1" }, false, names), "Weekly review");
  assert.equal(targetWords({ kind: "new_task", outcome: "out_1" }, true, names), "A new task in Launch");
  assert.equal(targetWords({ kind: "task", item: "itm_1" }, true, names), "Check terms");
  assert.equal(targetWords({ kind: "task", item: "itm_gone" }, true, names), "A task", "never a raw id");
  assert.equal(targetWords(null, true, names), "");
});

test("a schedule goes from `when` to the form and back", () => {
  const H = 3_600_000;
  for (const when of [
    { kind: "manual" },
    { kind: "every", interval: H },
    { kind: "every", interval: 24 * H },
    { kind: "at", at: { times: [9 * 60], days: [] } },
    { kind: "at", at: { times: [8 * 60 + 30], days: [...WORKDAYS] } },
    { kind: "at", at: { times: [17 * 60], days: ["fri"] } },
  ]) {
    assert.deepEqual(whenOf(scheduleOf(when), when), when, JSON.stringify(when));
  }
  assert.equal(scheduleOf({ kind: "at", at: { times: [60], days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] } }).often, "daily");
  // One the form does not offer is left as it is.
  const odd = { kind: "every", interval: 7 * 60_000 };
  assert.equal(scheduleOf(odd).often, "keep");
  assert.deepEqual(whenOf(scheduleOf(odd), odd), odd);
  const two = { kind: "at", at: { times: [60, 120], days: [] } };
  assert.deepEqual(whenOf(scheduleOf(two), two), two);
  assert.equal(clockText(9 * 60 + 5), "09:05");
  assert.equal(minutesOf("09:05"), 545);
  assert.equal(minutesOf("24:00"), null);
  assert.equal(minutesOf("soon"), null);
});

test("a thread a routine opened is never listed; one it keeps or a project's discussion still takes messages", () => {
  const HIVE = { id: "rol_hive", project_role: "hive", name: "hive" };
  const roles = { hive: new Set(["rol_hive"]), workspace: new Set() };
  const p = (row) => Object.fromEntries(LISTED_BY.map((f) => [f, f.split(".").reduce((v, k) => (v && typeof v === "object" ? v[k] : undefined), row)]).filter(([, v]) => v !== undefined));
  const hidden = { id: "thr_r", project: "prj_a", role: "rol_hive", origin: { kind: "routine", routine: "rtn_1" } };
  const listed = { ...hidden, origin: { kind: "routine", routine: "rtn_1", listed: true } };
  assert.ok(LISTED_BY.includes("origin.listed"));
  assert.equal(listedThread(p(hidden), roles), false);
  assert.equal(listedThread(p(listed), roles), false, "a project routine's Hive discussion, read from Routines");
  assert.equal(canMessageThread(hidden, HIVE), false);
  assert.equal(canMessageThread(listed, HIVE), true);
  const home = { id: "thr_s", project: null, origin: { kind: "routine", routine: "rtn_2", listed: true } };
  assert.equal(listedThread(p(home), roles), false, "a Home routine's kept thread, read from Routines");
  assert.equal(canMessageThread(home, undefined), true);
  // A fresh Home thread each run: read only, and not listed either.
  const fresh = { id: "thr_f", project: null, origin: { kind: "routine", routine: "rtn_3" } };
  assert.equal(listedThread(p(fresh), roles), false);
  assert.equal(canMessageThread(fresh, undefined), false);
  // A routine that posts in a thread the member named leaves it as it was: listed.
  const named = { id: "thr_m", project: null, origin: { kind: "member", member: "mem_1" } };
  assert.equal(listedThread(p(named), roles), true, "a Home thread a routine posts in");
  const discussion = { id: "thr_d", project: "prj_a", role: "rol_hive", origin: { kind: "member", member: "mem_1" } };
  assert.equal(listedThread(p(discussion), roles), true, "a project discussion a routine posts in");
});

test("a drag carries outcomes and tasks as references, and nothing else of ours", () => {
  assert.equal(REF_MIME.startsWith(PILL_MIME_PREFIX), true);
  for (const kind of ["thread", "project", "outcome", "item"]) {
    const ref = { kind, id: `x_${kind}`, title: "T" };
    assert.deepEqual(readRefPayload(refPayload(ref)), ref, kind);
  }
  assert.equal(readRefPayload(JSON.stringify({ kind: "board", id: "x" })), null);
  assert.equal(readRefPayload(JSON.stringify({ kind: "outcome", id: "" })), null);
  assert.equal(readRefPayload("not json"), null);
  assert.equal(refIcon("outcome"), "i-flag");
  assert.equal(refIcon("item"), "i-allow");
  assert.equal(refIcon("project"), "i-folder");
  assert.equal(refIcon("thread"), "i-bubble");
});
