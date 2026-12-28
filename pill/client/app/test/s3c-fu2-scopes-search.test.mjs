// Wave S3c-FU2 (#29273): on a hub that scopes pages of threads (`threads_page_scopes`), an outcome's check-ins are read
// from the hub's page of that outcome's own (its parts' and their tasks' too), never cut out of the device's list by
// newer check-ins of other outcomes; an outcome with none draws no fold; and ⌘K's Discussions and Threads, each alone,
// page on their own with the device's own hits of that kind counted. "Other" and older hubs keep S3c-FU's project pages.
// The pure rules are run (the device's list through the sync package's own `List`); the screens are read from their
// sources.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";
import { asEnglish } from "./i18n-english.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const source = (path) => asEnglish(readFileSync(resolve(SRC, path), "utf8"));

const hive = await load("thread/hive-activity");
const order = await load("search/order", { "@pill/sync": 'import { THREADS_PAGE_QUERY_MAX } from "../../../sync/src/frames";' });
const P = await load("paging");
const { List } = await load("../../sync/src/lists");

const PRJ = "prj_01JD0000000000000000000002";
const OURS = "out_01JD0000000000000000000021";
const PART = "out_01JD0000000000000000000031";
const THEIRS = "out_01JD0000000000000000000041";
const checkIn = (n, outcome, extra = {}) => ({
  id: `thr_01JD${String(n).padStart(22, "0")}`,
  project: PRJ,
  title: "Hive check-in",
  state: "asleep",
  created_rev: n,
  origin: { kind: "hub", why: "Hive check-in", hidden: true, scope: { kind: "outcome", outcome } },
  ...extra,
});

test("an outcome's page of check-ins: scoped to it on a hub that scopes pages, never for Other", () => {
  assert.deepEqual(hive.hiveActivityPageQuery(PRJ, true, OURS), { project: PRJ, bucket: "agent", hiddenHub: true, outcome: OURS });
  assert.deepEqual(hive.hiveActivityPageQuery(PRJ, true, "other"), { project: PRJ, bucket: "agent", hiddenHub: true }, "Other is no outcome's id");
  assert.deepEqual(hive.hiveActivityPageQuery(PRJ, true, null), { project: PRJ, bucket: "agent", hiddenHub: true });
  assert.deepEqual(hive.hiveActivityPageQuery(PRJ, false), { project: PRJ, bucket: "agent" }, "an older hub: every agent's thread");
  // Its own list: never the project's, whose ids and cursor it does not share.
  assert.notEqual(P.pageKey("threads", hive.hiveActivityPageQuery(PRJ, true, OURS)), P.pageKey("threads", hive.hiveActivityPageQuery(PRJ, true)));
  assert.notEqual(P.pageKey("threads", hive.hiveActivityPageQuery(PRJ, true, OURS)), P.pageKey("threads", hive.hiveActivityPageQuery(PRJ, true, PART)));
});

test("100 newer check-ins of another outcome never crowd out an outcome's 2 older ones its page read (the 60 cap)", () => {
  // The device holds ours (the oldest) and 100 newer of another outcome: as a working set holds pages read elsewhere.
  const ours = [checkIn(1, OURS), checkIn(2, PART)];
  const theirs = Array.from({ length: 100 }, (_, i) => checkIn(100 + i, THEIRS));
  const held = [...ours, ...theirs].map((r) => [r.id, r]);
  const byId = new Map(held);
  const spec = hive.hiveActivitySpec(PRJ, hive.HIVE_ACTIVITY_LIMIT);
  const listed = new List(spec, held).keys;
  assert.equal(listed.length, hive.HIVE_ACTIVITY_LIMIT, "the device's list is cut to the newest 60");
  const forOutcome = (keys) => hive.workersForOutcome(keys.map((k) => byId.get(k)).filter(Boolean), new Set([OURS, PART]), () => null);
  // The trap: the newest 60 are all theirs.
  assert.deepEqual(forOutcome(listed), [], "without the page's ids the outcome's own are cut out");
  // The outcome's own page (`threads_page` with `outcome`) gave ours: held beside the list, each once.
  const keys = hive.heldWorkerKeys(listed, ours.map((r) => r.id));
  assert.equal(keys.length, listed.length + 2);
  assert.equal(new Set(keys).size, keys.length, "none twice");
  assert.deepEqual(forOutcome(keys).map((r) => r.id), [ours[1].id, ours[0].id], "both, newest first");
});

test("the rows a page read are held once beside the list; with no page, the list as it is", () => {
  assert.deepEqual(hive.heldWorkerKeys(["a", "b"], []), ["a", "b"]);
  assert.deepEqual(hive.heldWorkerKeys(["a", "b"], ["b", "c"]), ["a", "b", "c"]);
  assert.deepEqual(hive.heldWorkerKeys([], ["c", "d"]), ["c", "d"]);
  const listed = ["a"];
  assert.equal(hive.heldWorkerKeys(listed, []), listed, "the same array: nothing redraws");
});

test("an outcome with no check-ins draws no fold; one past a page says how many more, by count alone", () => {
  // The hub's first page of an outcome with none: no rows, nothing more.
  const none = { ...P.IDLE, started: true, total: 0, hasMore: false, loaded: 0 };
  assert.equal(P.offersMore(true, none), false);
  assert.deepEqual(hive.workersForOutcome([checkIn(5, THEIRS)], new Set([OURS]), () => null), []);
  const ci = source("outcome/CheckIns.tsx");
  assert.match(ci, /<Show when=\{props\.rows\.length > 0\}>\s*<Fold class="tkci"/, "Task 5: no fold with no rows");
  // Past a page: "Load more · N", N this outcome's own left (never a held count that could pass the hub's total).
  assert.equal(P.loadMoreLabel({ total: 75, loaded: 50 }, 0), "Load more · 25");
  assert.equal(P.loadMoreLabel({ total: 1_250, loaded: 50 }, 0), "Load more · 1,200");
  assert.match(ci, /scoped\(\) \? loadMoreLabel\(page\.state\(\), props\.held \?\? 0\) : "Load more"/, "counted from the scoped rows drawn (R2-M2)");
  // Its name starts with the words shown, count and all (WCAG 2.5.3 label in name), then says what it loads.
  assert.match(ci, /class="pgm" aria-label=\{moreName\(\)\}/);
  assert.match(ci, /return !page\.state\(\)\.loading && !scoped\(\) \? "Load more check-ins" : `\$\{label\}, check-ins`;/);
  assert.match(source("shell/sync.css"), /@media \(pointer:coarse\)\{\.pgm\{height:44px\}\}/, "44px to a finger");
});

test("the check-ins are scoped only on a hub that said `threads_page_scopes`, and never for Other", () => {
  const ci = source("outcome/CheckIns.tsx");
  assert.match(ci, /const scopes = \(\) => status\(\)\?\.threadsPageScopes === true;/);
  assert.match(ci, /return isOutcomeId\(o\) && scopes\(\) \? o : null;/, "an outcome's id the hub parses: never Other, never a malformed link");
  assert.match(ci, /get pages\(\) \{\s*return untrack\(scoped\) \? 1 : RELINK_PAGES;/, "one scoped page; the project's RELINK_PAGES otherwise");
  assert.match(ci, /return stickyWorkerIds\(prev, o && p \? `\$\{p\}\\u0001\$\{o\}` : "", page\.state\(\)\.ids\);/, "the scoped pages' ids, kept across lines");
  assert.match(ci, /const keys = createMemo\(\(\) => \(scoped\(\) \? heldWorkerKeys\(listed\(\), sticky\(\)\.ids\) : listed\(\)\)/, "held beside the list only when scoped; Other and older hubs: the list alone");
  assert.match(ci, /const rows = useRowsOf\("thread", keys\);/, "one watch a row, never one subscription each");
  assert.equal((ci.match(/usePage\(/g) ?? []).length, 1, "one page read, shared by the fold and its rows");
  assert.match(ci, /const page = useHiveWorkersPage\(\s*\(\) => props\.project,\s*\(\) => props\.outcome,\s*\(\) => props\.held \?\? 0,\s*\);/, "the fold's Load more reads the same list as its rows");
  const oc = source("outcome/Outcome.tsx");
  assert.match(oc, /const projectWorkers = useHiveWorkers\(\s*\(\) => project\(\),\s*\(\) => \(real\(\) \? props\.id : null\),\s*\);/);
});

test("⌘K: Discussions or Threads alone page on their own on a hub that scopes pages; All asks both", () => {
  assert.deepEqual(order.titlePageQuery("plan", { kind: "project", id: PRJ }, "discussions"), { query: "plan", project: PRJ, bucket: "all", hiddenHub: false, searchKind: "discussions" });
  assert.deepEqual(order.titlePageQuery("plan", { kind: "all" }, "threads"), { query: "plan", bucket: "all", hiddenHub: false, searchKind: "threads" });
  assert.deepEqual(order.titlePageQuery("plan", { kind: "all" }), { query: "plan", bucket: "all", hiddenHub: false }, "no kind: both");
  assert.equal(order.titlePageQuery("  ", { kind: "all" }, "threads"), null);
  for (const scopes of [true, false]) {
    assert.equal(order.titleSearchKind("discussions", scopes), scopes ? "discussions" : undefined);
    assert.equal(order.titleSearchKind("threads", scopes), scopes ? "threads" : undefined);
    for (const k of ["all", "tasks", "outcomes"]) assert.equal(order.titleSearchKind(k, scopes), undefined, k);
  }
  // Each kind's list is its own: its cursor, total and ids never another's.
  const q = (k) => P.pageKey("threads", order.titlePageQuery("plan", { kind: "all" }, k));
  assert.equal(new Set([q(undefined), q("discussions"), q("threads")]).size, 3);
  // The device's own hits counted past are the page's kind's alone.
  const cats = { discussions: { titled: 4 }, threads: { titled: 9 } };
  assert.equal(order.titledHeldOf(cats, "discussions"), 4);
  assert.equal(order.titledHeldOf(cats, "threads"), 9);
  assert.equal(order.titledHeldOf(cats, undefined), 13);
  assert.equal(order.titledHeldOf({ discussions: {}, threads: {} }, undefined), 0);
});

test("⌘K's wiring: the kind alone asked at once (the words still rest), Nothing found held while it is read", () => {
  const s = source("search/Search.tsx");
  assert.match(s, /const narrowsScopes = createMemo\(\(\) => workingSetActive\(\) && status\(\)\?\.threadsPageScopes === true\);/);
  assert.match(s, /const searchKind = createMemo\(\(\) => titleSearchKind\(kind\(\), narrowsScopes\(\)\)\);/);
  assert.match(s, /const titledHeld = \(\) => titledHeldOf\(hits\.cats\(\), searchKind\(\)\);/);
  assert.match(s, /titlePageQuery\(titleAsked\(\), choice\(\), searchKind\(\)\)/);
  // The words do not change with the kind (`hubTitleWords` is the same for All, Discussions and Threads): no new wait.
  assert.equal(order.hubTitleWords("juniper", "all"), order.hubTitleWords("juniper", "discussions"));
  assert.equal(order.hubTitleWords("juniper", "all"), order.hubTitleWords("juniper", "threads"));
  // A new kind's list has not started: "Nothing found" waits for it.
  assert.match(s, /return st\.loading \|\| \(!st\.started && lineReady\(\)\);/);
  // The query-keyed lists stay bounded, a kind's among them.
  assert.equal(P.QUERY_ENTRIES_MOST, 32);
});
