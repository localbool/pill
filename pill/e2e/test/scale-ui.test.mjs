// Test 5 (P1-4): a UI metric that was not measured fails; a scroll probe with no
// room while the list holds more than fits fails.

import assert from "node:assert/strict";
import { test } from "node:test";
import { SCROLLERS, UI_SLOS, judgeUi, scrollProblems } from "../lib/scale-ui.mjs";
import { checkSlos } from "../lib/stats.mjs";

const good = { threadSwitchP95Ms: 20, sidebarFps: 60, sidebarLongTasks: 0, boardFps: 60, typingP95Ms: 16, domNodes: 4000, jsHeapMB: 80, sidebarRows: 1000, sidebarScroll: { found: true, room: 20000, height: 700 }, boardPosts: 300, boardScroll: { found: true, room: 9000, height: 800 } };

test("every UI metric is required", () => {
  for (const k of ["sidebarFps", "boardFps", "typingP95Ms", "threadSwitchP95Ms", "domNodes", "jsHeapMB"]) assert.equal(UI_SLOS.find((s) => s.metric === k)?.required, true, k);
  assert.deepEqual(judgeUi(good), []);
});

test("a null sidebarFps or boardFps fails the UI judgement", () => {
  for (const k of ["sidebarFps", "boardFps", "typingP95Ms", "jsHeapMB"]) {
    const broken = judgeUi({ ...good, [k]: null });
    assert.ok(broken.some((b) => b.metric === k && b.why === "not measured"), k);
    assert.ok(checkSlos({ ...good, [k]: undefined }, UI_SLOS).some((b) => b.metric === k));
  }
});

test("room 0 while the sidebar holds more rows than fit fails; a short list with no room does not", () => {
  const broken = judgeUi({ ...good, sidebarScroll: { found: true, room: 0, height: 700 }, sidebarFps: null });
  assert.ok(broken.some((b) => b.metric === "sidebarScroll"));
  assert.deepEqual(scrollProblems({ ...good, sidebarRows: 5, sidebarScroll: { found: true, room: 0, height: 700 } }), []);
  assert.ok(scrollProblems({ ...good, boardScroll: { found: true, room: 0, height: 800 } }).some((b) => b.metric === "boardScroll"));
  assert.ok(scrollProblems({ ...good, sidebarScroll: { found: false, room: 0 } }).some((b) => /not found/.test(b.why)));
  assert.match(SCROLLERS.sidebar, /\.col/);
});

test("the page probes keep their regex escapes (a template literal eats a lone backslash)", async () => {
  const { EXPAND_SIDEBAR, SIDEBAR_TOTAL } = await import("../lib/scale-ui.mjs");
  for (const probe of [EXPAND_SIDEBAR, SIDEBAR_TOTAL]) assert.ok(probe.includes("/^Show\\s+([0-9][0-9,]*)\\s+more$/"), probe.slice(0, 400));
  // A fake sidebar: 7 thread rows shown; Discussions' "Show 997 more" (its words, then "4 unread" beside them), Home's
  // "Show 1,003 more", and Outcomes' own "Show 20 more", which is never a thread list's.
  const rows = Array.from({ length: 7 }, () => ({}));
  const more = (words, outcomes = false) => {
    const el = { textContent: `${words}4 unread`, clicked: 0, querySelector: (q) => (q === ".one" ? { textContent: ` ${words} ` } : null), closest: (q) => (outcomes && q.startsWith("section[aria-label^=") ? {} : null) };
    el.click = () => el.clicked++;
    return el;
  };
  const toggles = [more("Show 997 more"), more("Show 1,003 more"), more("Show 20 more", true)];
  const doc = { querySelectorAll: (sel) => (sel.includes("[data-thread-id]") ? rows : sel.includes("[data-more-toggle=expand]") ? toggles : []) };
  // N is the rows the list folds away: added as it is, never less the six shown.
  assert.equal(new Function("document", `return ${SIDEBAR_TOTAL}`)(doc), 7 + 997 + 1003);
  assert.equal(new Function("document", `return ${EXPAND_SIDEBAR}`)(doc), 2, "the two thread lists, never Outcomes'");
  assert.deepEqual(toggles.map((t) => t.clicked), [1, 1, 0]);
});
