// Wave S3c-FU2 Step 4 (#29615): an outcome's check-ins read as the hub scopes its page, its parts at any depth (P2-1);
// the scoped pages' ids kept across a reconnect and Load more until another outcome shows (P2-2); and every id the app
// recognises, or takes from a route, read as the hub parses it, the first of its 26 letters at most 7, so a malformed id
// never reaches a typed frame that would drop the line (P2-3). The rules are run: the device's pages through the real
// `createPaging`, the recognisers as the app calls them.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const source = (path) => readFileSync(resolve(SRC, path), "utf8");

const hive = await load("thread/hive-activity");
const P = await load("paging");
const ids = await load("ids");
const E = await load("attach/entityIds");
const R = await load("md/imageRef");
const D = await load("dictation/context");
const F = await load("attach/format");

const PRJ = "prj_01JD0000000000000000000002";
const id = (prefix, n) => `${prefix}_01JD${String(n).padStart(22, "0")}`;
const outcome = (n, parent) => ({ id: id("out", n), project: PRJ, parent: parent ?? null, title: `Outcome ${n}` });
const checkIn = (n, scope) => ({ id: id("thr", n), project: PRJ, created_rev: n, origin: { kind: "hub", why: "Hive check-in", hidden: true, scope: { kind: "outcome", outcome: scope } } });

test("P2-1: an outcome's check-ins are its parts' at any depth, as the hub's page holds them", () => {
  const [root, part, sub, other] = [outcome(1), outcome(2, id("out", 1)), outcome(3, id("out", 2)), outcome(4)];
  const rows = [root, part, sub, other];
  assert.deepEqual([...hive.outcomeSubtree(rows, root.id)].sort(), [root.id, part.id, sub.id].sort(), "root -> part -> sub-part");
  assert.deepEqual([...hive.outcomeSubtree(rows, part.id)].sort(), [part.id, sub.id].sort());
  assert.deepEqual([...hive.outcomeSubtree(rows, sub.id)], [sub.id]);
  assert.deepEqual([...hive.outcomeSubtree([], root.id)], [root.id], "the outcome itself, its row not held");
  const [a, b] = [outcome(5, id("out", 6)), outcome(6, id("out", 5))];
  assert.deepEqual([...hive.outcomeSubtree([a, b], a.id)].sort(), [a.id, b.id].sort(), "a loop of parents, read once round");
  // The hub's first page of the root's check-ins: 50 of the sub-part's, the newest. Its direct parts alone drew none.
  const page = Array.from({ length: 50 }, (_, i) => checkIn(100 + i, sub.id));
  const direct = new Set([root.id, part.id]);
  assert.equal(hive.workersForOutcome(page, direct, () => null).length, 0, "with its direct parts alone: an empty fold, and Load more gone");
  assert.equal(hive.workersForOutcome(page, hive.outcomeSubtree(rows, root.id), () => null).length, 50, "every row the page gave is drawn");
  const oc = source("outcome/Outcome.tsx");
  assert.match(oc, /const projectOutcomes = usePicks\([^\n]*\["parent"\]\);/, "R2-M4: one subscription for the project's outcomes");
  assert.match(oc, /return outcomeSubtree\(keys\.map\(\(id\) => \(\{ id, parent: picked\[id\]\?\.parent \?\? null \}\)\), props\.id\);/);
  assert.match(oc, /workersForOutcome\(projectWorkers\(\), checkInOutcomeIds\(\),/);
  assert.match(oc, /const ids = createMemo\(\(\) => new Set\(\[props\.id, \.\.\.parts\(\)\.map\(\(p\) => str\(p\.id\)\)\]\)\);/, "the task list keeps its own parts");
});

/** A wire whose pages are answered by hand (as paging.test.mjs's). */
function fakeWire() {
  const w = { line: 1, asks: [], active: () => true, ready: () => true, epoch: () => w.line, page: (kind, query) => new Promise((resolve, reject) => w.asks.push({ kind, query, resolve, reject })), later: () => {} };
  return w;
}
const tick = () => new Promise((r) => setTimeout(r, 0));
const pageOf = (from, n, cursor) => ({ rev: 9, rows: Array.from({ length: n }, (_, i) => ({ kind: "thread", row: { id: id("thr", from + i) } })), total: 120, hasMore: cursor !== null, nextCursor: cursor, held: true });

test("P2-2: the scoped pages' ids stay across a reconnect and Load more, until another outcome shows", async () => {
  const w = fakeWire();
  const paging = P.createPaging(w);
  const q = hive.hiveActivityPageQuery(PRJ, true, id("out", 1));
  const key = `${PRJ}\u0001${id("out", 1)}`;
  const stop = paging.subscribe("threads", q, () => {});
  let sticky;
  const read = () => (sticky = hive.stickyWorkerIds(sticky, key, paging.state("threads", q).ids));
  void paging.ensure("threads", q, { pages: 1 });
  w.asks[0].resolve(pageOf(0, 50, "c1"));
  await tick();
  read();
  assert.equal(sticky.ids.length, 50);
  // Load more: page 2.
  void paging.more("threads", q, { atLeast: 1 });
  w.asks[1].resolve(pageOf(50, 50, "c2"));
  await tick();
  read();
  assert.equal(sticky.ids.length, 100);
  // A new line: the pages start again, page 1 alone and none read yet.
  w.line = 2;
  paging.relink();
  assert.deepEqual([...paging.state("threads", q).ids], [], "the page's own ids are let go");
  const kept = sticky;
  read();
  assert.equal(sticky, kept, "every row read before the line is still held: the same object, nothing redraws");
  paging.ready();
  const again = w.asks.at(-1);
  assert.equal(again.query.after, undefined, "page 1 again");
  again.resolve(pageOf(0, 50, "c1"));
  await tick();
  read();
  assert.equal(sticky, kept, "page 1 again adds nothing");
  assert.equal(sticky.ids.length, 100, "page 2's rows kept, without a second Load more");
  // A new check-in on page 1: added.
  sticky = hive.stickyWorkerIds(sticky, key, [id("thr", 999)]);
  assert.equal(sticky.ids.length, 101);
  // Another outcome (or project): afresh. Unscoped: none.
  assert.deepEqual(hive.stickyWorkerIds(sticky, `${PRJ}\u0001${id("out", 2)}`, []).ids, []);
  assert.deepEqual(hive.stickyWorkerIds(sticky, "", [id("thr", 5)]).ids, [], "Other and older hubs keep none");
  stop();
});

test("R2-M2: after a reconnect, Load more counts from the rows drawn and one press reads past them", async () => {
  const w = fakeWire();
  const paging = P.createPaging(w);
  const q = hive.hiveActivityPageQuery(PRJ, true, id("out", 1));
  const key = `${PRJ}\u0001${id("out", 1)}`;
  const stop = paging.subscribe("threads", q, () => {});
  let sticky;
  const read = () => (sticky = hive.stickyWorkerIds(sticky, key, paging.state("threads", q).ids));
  const held = () => hive.stickyHeld(sticky, paging.state("threads", q).total);
  void paging.ensure("threads", q, { pages: 1 });
  w.asks[0].resolve(pageOf(0, 50, "c1"));
  await tick();
  read();
  void paging.more("threads", q, { atLeast: held() + 1 });
  w.asks[1].resolve(pageOf(50, 50, "c2"));
  await tick();
  read();
  assert.equal(held(), 100);
  assert.equal(P.loadMoreLabel(paging.state("threads", q), held()), "Load more · 20");
  // A new line: page 1 again alone. Its `loaded` says 50, but 100 are drawn.
  w.line = 2;
  paging.relink();
  paging.ready();
  w.asks.at(-1).resolve(pageOf(0, 50, "c1"));
  await tick();
  read();
  assert.equal(paging.state("threads", q).loaded, 50);
  assert.equal(P.loadMoreLabel(paging.state("threads", q), 0), "Load more · 70", "counted from what was read: over-reports");
  assert.equal(P.loadMoreLabel(paging.state("threads", q), held()), "Load more · 20", "counted from what is drawn");
  // One press: page 2 (drawn already) and page 3 after it, without a second press.
  const asked = w.asks.length;
  void paging.more("threads", q, { atLeast: held() + 1 });
  assert.equal(w.asks.length, asked + 1);
  assert.equal(w.asks.at(-1).query.after, "c1");
  w.asks.at(-1).resolve(pageOf(50, 50, "c2"));
  await tick();
  assert.equal(w.asks.length, asked + 2, "read on past the rows drawn");
  assert.equal(w.asks.at(-1).query.after, "c2");
  w.asks.at(-1).resolve(pageOf(100, 20, null));
  await tick();
  read();
  assert.equal(held(), 120);
  assert.equal(P.offersMore(true, paging.state("threads", q), held()), false, "all drawn: no Load more");
  // Never past the hub's total (a row read before the line may since have left the list); no total yet: what is held.
  assert.equal(hive.stickyHeld({ key, ids: ["a", "b", "c"] }, 2), 2);
  assert.equal(hive.stickyHeld({ key, ids: ["a", "b", "c"] }, null), 3);
  stop();
});

test("R2-M3: words and names that are only id-shaped stay hidden, a first letter past 7 too", () => {
  const tail = "1M97EWDP5QCEZDEZM20FGYDE0";
  for (const first of "07") assert.equal(F.plainReason(`thread thr_${first}${tail} is closed`, "Not sent"), "Not sent", first);
  for (const first of "89AHZ") {
    assert.equal(F.plainReason(`thread thr_${first}${tail} is closed`, "Not sent"), "Not sent", `${first}: a reason naming an id`);
    assert.equal(F.placeOf({ on: "image", name: `att_${first}${tail}` }), "Picture", `${first}: an attachment's id`);
    assert.equal(F.placeOf({ on: "image", name: `pill-att://att_${first}${tail}` }), "Picture", first);
    assert.equal(F.placeOf({ on: "image", name: `thr_${first}${tail}` }), "Picture", `${first}: a name that is only an id`);
  }
  assert.equal(F.plainReason("The thread is closed", "Not sent"), "The thread is closed");
  assert.equal(F.placeOf({ on: "image", name: "diagram.png" }), "diagram.png");
});

test("P2-3: an id is read as the hub parses it: 26 Crockford letters, the first at most 7", () => {
  const tail = "1M97EWDP5QCEZDEZM20FGYDE0";
  assert.equal(ids.ULID_BODY, "[0-7][0-9A-HJKMNP-TV-Z]{25}");
  for (const first of "01234567") assert.equal(ids.isOutcomeId(`out_${first}${tail}`), true, first);
  for (const first of "89AHZ") {
    assert.equal(ids.isOutcomeId(`out_${first}${tail}`), false, `${first}: past 128 bits`);
    assert.equal(ids.isThreadId(`thr_${first}${tail}`), false, first);
    assert.equal(E.isEntityId(`thr_${first}${tail}`), false, `entityIds: ${first}`);
    assert.equal(E.findIds(`see thr_${first}${tail} now`).length, 0, `no chip for ${first}`);
    assert.equal(R.WIKI_ASSET.test(`was_${first}${tail}`), false);
    assert.equal(D.validThread(`thr_${first}${tail}`), undefined);
    assert.equal(D.validProject(`prj_${first}${tail}`), undefined);
  }
  assert.equal(E.isEntityId(`thr_0${tail}`), true);
  assert.equal(D.validThread(`thr_0${tail}`), `thr_0${tail}`);
  assert.equal(ids.isOutcomeId("other"), false, "Other is no outcome's id");
  assert.equal(ids.isOutcomeId(`thr_0${tail}`), false, "another kind's id");
  assert.equal(ids.isOutcomeId(`out_0${tail.slice(1)}`), false, "too short");
  assert.equal(ids.isOutcomeId(undefined), false);
  // A malformed outcome from a link never scopes a page.
  assert.deepEqual(hive.hiveActivityPageQuery(PRJ, true, `out_8${tail}`), { project: PRJ, bucket: "agent", hiddenHub: true });
  assert.deepEqual(hive.hiveActivityPageQuery(PRJ, true, `out_7${tail}`), { project: PRJ, bucket: "agent", hiddenHub: true, outcome: `out_7${tail}` });
});

test("P2-3: every recogniser that can lead to a frame reads the hub's shape; a route's id is checked before a typed read", () => {
  const sites = [
    "attach/entityIds.ts",
    "attach/entityMarks.ts",
    "attach/userText.ts",
    "attach/format.ts",
    "dictation/context.ts",
    "files/fileLinks.ts",
    "thread/composerHistory.ts",
    "md/imageRef.ts",
    "md/LocalImage.tsx",
    "thread/RichEditor.tsx",
    "thread/blocks.ts",
    "thread/chipOpens.ts",
    "thread/composerModel.ts",
    "thread/pending.ts",
    "views/commands.ts",
    "wiki/editing.ts",
  ];
  // Kept as they were: the patterns that hide a raw id in words (any id, a malformed one too).
  // (and `ID_HINT`, a cheap look before `findIds` reads the words strictly).
  const hiding = { "attach/format.ts": [/att_\[0-9A-HJKMNP-TV-Z\]\{26\}\) "/, /^const (RAW_ID|ATT_NAME|ID_NAME) = /], "attach/userText.ts": [/ATT_IN_NAME/], "md/LocalImage.tsx": [/ATT_WORDS/], "attach/entityMarks.ts": [/ID_HINT/] };
  for (const path of sites) {
    const lines = source(path).split("\n").filter((l) => l.includes("[0-9A-HJKMNP-TV-Z]{26}"));
    const left = lines.filter((l) => !(hiding[path] ?? []).some((re) => re.test(l)));
    assert.deepEqual(left, [], `${path}: an id recognised as the hub would never parse it`);
  }
  assert.match(source("attach/entityIds.ts"), /_\$\{ULID_BODY\}/);
  assert.match(source("views/commands.ts"), /_\$\{ULID_BODY\}/);
  // Routes: a thread's and an outcome's id are checked before a row, a window or a page is asked of the hub.
  const t = source("thread/Thread.tsx");
  assert.match(t, /const tid = \(\) => \(isThreadId\(props\.id\) \? props\.id : null\);\s*const row = useRow\("thread", tid\);/);
  assert.match(t, /= useThread\(tid, 200, parked\);/);
  assert.match(t, /opensDiscussions\(\) && hubTid\(\) \?/);
  assert.match(t, /const isolated = useIsolated\(tid\);/, "R2-M1: the Isolated VM read asks only for an id the hub parses");
  const oc = source("outcome/Outcome.tsx");
  assert.match(oc, /const real = \(\) => !isOther\(\) && isOutcomeId\(props\.id\);/);
  assert.match(oc, /return real\(\) \? \{ project: p, outcome: props\.id \} : null;/);
  assert.match(oc, /return isTypedId\("itm", item\) \? item : null;/, "R2-M1: the route's task, read and opened only when the hub parses it");
  assert.match(source("outcome/CheckIns.tsx"), /return isOutcomeId\(o\) && scopes\(\) \? o : null;/);
  // `ids.ts` is pure (no imports), so a module tested under Node may take it; `hive-activity.ts` never reads the route.
  assert.doesNotMatch(source("ids.ts"), /^import /m);
  assert.doesNotMatch(source("thread/hive-activity.ts"), /from "\.\.\/route"/);
});

test("⌘K's Load more meets the finger's 44px floor on a coarse tablet, not only on a phone", () => {
  const css = readFileSync(resolve(SRC, "design/screens.css"), "utf8");
  assert.match(css, /@media \(pointer:coarse\)\{:where\(\.s10h\) \.rr\.mo,\.rr\.mo:where\(\.s10h\)\{min-height:44px\}\}/);
  assert.match(css, /\.phn \.s10h\{--tap:44px;/, "the phone's rows, as before");
});
