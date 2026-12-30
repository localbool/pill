// The stock Views' harness (stock-view-harness.mjs) held to the kit: every helper kit 3 adds has a stand-in that refuses
// what the kit refuses, in its words, and keeps what it was asked, so a kit 3 stock View's own test runs its bundle.

import { test } from "node:test";
import assert from "node:assert/strict";
import { handClock, runBundle } from "./stock-view-harness.mjs";
import { load } from "./ts.mjs";

const { KIT3_HELPERS } = await load("sidebar-pages/lint");
const { makeUi3 } = await load("sidebar-pages/ui");
const kit = makeUi3({ num: String, windowOf: () => ({}) });
const page = (script) => `<main class="u-page"><h2>Work</h2><div id="a"></div><div id="b"></div></main><script>${script}</script>`;

test("every helper kit 3 adds has a stand-in, and no other", async () => {
  const at = await runBundle(page("window.names = Object.keys(pill.ui);"), {});
  const kit2 = ["filterBar", "splitPane", "diffViewer", "timeline"];
  assert.deepEqual([...at.win.names].filter((n) => !kit2.includes(n)).sort(), [...KIT3_HELPERS].sort());
  assert.deepEqual(Object.keys(kit).sort(), [...KIT3_HELPERS].sort(), "and the kit has each");
});

test("a stand-in refuses what the kit refuses, in its words", async () => {
  const { win, doc } = await runBundle(page(""), {});
  const said = (call) => {
    try {
      call();
      return null;
    } catch (e) {
      return e.message;
    }
  };
  for (const name of KIT3_HELPERS.filter((n) => n !== "ago")) {
    for (const opts of [undefined, {}, { label: "" }, ...(["splitButton", "agentActivity"].includes(name) ? [] : [{ label: "Work" }])]) {
      const why = said(() => kit[name](doc.body, opts));
      assert.match(why, new RegExp(`^pill\\.ui: ${name}\\(`), name);
      assert.equal(said(() => win.pill.ui[name](doc.body, opts)), why, `${name} ${JSON.stringify(opts)}`);
    }
  }
});

test("ago says what the kit's does, from the test's own clock", async () => {
  const clock = handClock();
  const { win } = await runBundle(page(""), {}, { clock });
  const now = clock.now();
  for (const back of [-5, 0, 59, 60, 3599, 3600, 86_400, 604_800, 31_536_000, 90_000_000]) {
    const at = now - back * 1000;
    assert.equal(win.pill.ui.ago(at), kit.ago(at, now), `${back}s`);
    assert.equal(win.pill.ui.ago(new Date(at).toISOString()), kit.ago(at, now), `${back}s, as text`);
  }
  for (const at of ["never", null, undefined, NaN]) assert.equal(win.pill.ui.ago(at), "–");
  await clock.advance(120_000);
  assert.equal(win.pill.ui.ago(now), "2m", "it moves with the clock");
});

test("what a View asked of each is kept, and driven as a person would", async () => {
  const { ui, doc } = await runBundle(
    page(`
      const el = (id) => document.getElementById(id);
      const list = pill.ui.groupedList(el("a"), { label: "Work", groups: [], onSelect: (id) => { document.body.setAttribute("data-on", id); } });
      list.update({ groups: [{ id: "g", label: "Open", rows: [{ id: "r1", title: "One", icon: { name: "check", label: "Done" } }] }] });
      pill.ui.tabs(document.body, { label: "Detail", tabs: [{ id: "one", label: "One", panel: el("a") }, { id: "two", label: "Two", panel: el("b") }], onChange: (id) => { document.body.setAttribute("data-tab", id); } });
      pill.ui.splitButton(el("a"), { label: "Merge", menuLabel: "More", items: [] });
      pill.ui.checksLedger(el("a"), { label: "Checks", checks: [] });
      pill.ui.agentActivity(el("a"), { label: "Agent", thread: null }).destroy();
      pill.ui.patchViewer(el("b"), { label: "Files", files: [] }).goTo("src/a.rs");
    `),
    {},
  );
  assert.equal(ui.groupedLists[0].opts.groups[0].rows[0].title, "One");
  ui.groupedLists[0].opts.onSelect("r1");
  assert.equal(doc.body.getAttribute("data-on"), "r1");

  const [tabs] = ui.tabs;
  const hidden = () => ["a", "b"].map((id) => doc.getElementById(id).hidden);
  assert.deepEqual([tabs.active, hidden()], ["one", [false, true]], "the first is chosen when none is said");
  tabs.pick("two");
  assert.deepEqual([tabs.active, hidden(), doc.body.getAttribute("data-tab")], ["two", [true, false], "two"]);
  tabs.update({ label: "Detail of One" });
  assert.equal(tabs.active, "two", "an update keeps the tab chosen");
  tabs.update({ active: "one" });
  assert.deepEqual([tabs.active, hidden()], ["one", [false, true]]);

  assert.deepEqual([ui.splitButtons.length, ui.checksLedgers.length, ui.agentActivities[0].destroyed, ui.patchViewers[0].wentTo], [1, 1, true, "src/a.rs"]);
});
