// Opening from the Inbox while something is open beside its list (`shell/inboxSplit.ts`, Step 4 P2-1 and P2-2): an
// ask opened then is the list's, as one opened from the bare list is (its keys, its stepping on after an answer), and
// it takes the entry of the one open there, so closing it and then Back leaves the Inbox rather than reopening the
// one read before. Narrower, a notice takes the list's place: an ask opened from it is a jump, as before.

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadMany } from "./ts.mjs";

const ROUTE = {
  "../route":
    "const R = (globalThis.__route ??= { at: null, goes: [] }); const go = (to, opts) => void R.goes.push([to, opts]), goBack = () => {}, place = () => R.at, previousPlace = () => null, hashOf = (p) => JSON.stringify(p);",
};
const [O, I, F] = await loadMany(["asks/openAsk", "shell/inboxSplit", "asks/focusQueue"], ROUTE);
const R = globalThis.__route;
const at = (screen, project = "prj_a") => ((R.at = { project, screen }), (R.goes = []));
const last = () => R.goes.at(-1);
const resumed = [];
O.onAskOpenedFromList((id) => resumed.push(id));

test("a notice open beside the list, then an ask from the list: the list's, written over the notice's entry", () => {
  at({ kind: "needs", notice: "ntc_1" });
  I.setInboxBeside(true);
  O.openAsk("ask_a");
  assert.equal(F.openedFromList(), "ask_a", "the list's: J, K, A and Escape are its, an answer steps on");
  assert.deepEqual(last(), [{ project: "prj_a", screen: { kind: "needs", ask: "ask_a" } }, { replace: true }]);
  assert.deepEqual(resumed.splice(0), ["ask_a"], "opened from the list: the Quick review's resume runs");
});

test("an ask open beside the list, then another row: written over, never stacked", () => {
  at({ kind: "needs", ask: "ask_a" });
  I.setInboxBeside(true);
  O.openAsk("ask_b");
  assert.equal(F.openedFromList(), "ask_b");
  assert.deepEqual(last()[1], { replace: true });
  assert.equal(O.switchesBeside("prj_a"), true);
  assert.equal(O.switchesBeside("prj_other"), false, "another project's Inbox is another place");
  assert.equal(O.switchesBeside(null), false);
});

test("Home's own Inbox and every place's are two, though neither has a project", () => {
  at({ kind: "needs", home: true, notice: "ntc_1" }, null);
  I.setInboxBeside(true);
  assert.equal(O.switchesBeside("home"), true);
  assert.equal(O.switchesBeside(null), false);
  O.openAsk("ask_a");
  assert.deepEqual(last(), [{ project: null, screen: { kind: "needs", home: true, ask: "ask_a" } }, { replace: true }], "in the Inbox shown");
  O.openAsk("ask_a", { project: null });
  assert.deepEqual(last(), [{ project: null, screen: { kind: "needs", ask: "ask_a" } }, undefined], "every place's, named");
});

test("J and K on a notice beside the list: the next one listed and the one before, none past either end", () => {
  F.rememberNotices(["ntc_1", "ntc_2", "ntc_3"]);
  assert.equal(F.noticeBeside("ntc_1", 1), "ntc_2");
  assert.equal(F.noticeBeside("ntc_2", -1), "ntc_1");
  assert.equal(F.noticeBeside("ntc_1", -1), null, "none before the first");
  assert.equal(F.noticeBeside("ntc_3", 1), null, "none after the last");
  assert.equal(F.noticeBeside("ntc_gone", 1), null, "one the list no longer holds steps nowhere");
  // The keys' hint: on any of several, the first and the last too; never on one alone or one the list does not hold.
  assert.deepEqual(["ntc_1", "ntc_2", "ntc_3", "ntc_gone"].map(F.noticeSteps), [true, true, true, false]);
  F.rememberNotices(["ntc_2"]);
  assert.equal(F.noticeSteps("ntc_2"), false, "alone, the keys lead nowhere");
  F.rememberNotices([]);
  assert.equal(F.noticeBeside("ntc_1", 1), null, "an empty list forgets the last");
});

test("the bare list, or a narrow window: as before", () => {
  // The list alone, wide or narrow: an entry of its own over the list.
  for (const beside of [false, true]) {
    at({ kind: "needs" });
    I.setInboxBeside(beside);
    O.openAsk("ask_c");
    assert.equal(F.openedFromList(), "ask_c");
    assert.equal(last()[1], undefined, "pushed over the list");
  }
  // Narrow, a notice has the page: an ask opened from it is a jump, never the list's.
  at({ kind: "needs", notice: "ntc_1" });
  I.setInboxBeside(false);
  O.openAsk("ask_d");
  assert.equal(F.openedFromList(), null);
  assert.deepEqual(last()[1], { via: "jump" });
  assert.equal(O.switchesBeside("prj_a"), false);
  // A sibling stepped to in place (J, the stepper): written over, and the resume never runs for it.
  at({ kind: "needs", ask: "ask_c" });
  resumed.length = 0;
  O.openAsk("ask_e", { replace: true });
  assert.deepEqual(last()[1], { replace: true });
  assert.deepEqual(resumed, []);
});
