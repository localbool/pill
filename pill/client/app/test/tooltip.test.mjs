// The app's one tooltip with no page (kit/tooltip.ts, wiki design-system-and-ux/tooltips): which keys a tip's words end
// in, when a tip comes and goes, and the `title`s it blanks and puts back. In a page: tooltip-browser.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const W = await load("kit/tipWords");
const T = await load("kit/tipTiming");
const { titleKeeper } = await load("kit/tipTitles");

// ------------------------------------------------------------------ words
test("the keys at a tip's end stand apart from its words, as they are shown", () => {
  for (const [text, words, keys] of [
    ["Close (Esc)", "Close", "Esc"],
    ["Bold (⌘B)", "Bold", "⌘B"],
    ["Find (Ctrl+Shift+F)", "Find", "Ctrl+Shift+F"],
    ["Go to file (⌘ P)", "Go to file", "⌘P"],
    ["Go to file (Ctrl P)", "Go to file", "Ctrl+P"],
    ["Queue for the next turn (⌘⇧↵)", "Queue for the next turn", "⌘⇧↵"],
    ["Previous thread (Alt+↑)", "Previous thread", "Alt+↑"],
    ["Back to Plan (B) (⌘[)", "Back to Plan (B)", "⌘["],
    ["Previous match (Shift+Enter)", "Previous match", "Shift+Enter"],
    ["Delete (Del)", "Delete", "Del"],
    ["Present (F5)", "Present", "F5"],
  ])
    assert.deepEqual(W.splitKeys(text), { words, keys }, text);
});

test("words that end in something else are whole", () => {
  for (const text of ["Notes (3)", "Local (auto)", "Report (final)", "Report (v2)", "(Esc)", "Close Esc", "Plan (Alt text)", "Size (F13)", "A (⌘)", "Cost (Ctrl+)"]) assert.deepEqual(W.splitKeys(text), { words: text, keys: null }, text);
});

test("a letter alone is a key only where the words are a control's", () => {
  assert.deepEqual(W.splitKeys("Snooze (S)", true), { words: "Snooze", keys: "S" });
  assert.deepEqual(W.splitKeys("Vitamin (B)"), { words: "Vitamin (B)", keys: null });
  assert.deepEqual(W.splitKeys("Vitamin (b)", true), { words: "Vitamin (b)", keys: null });
});

test("a way back ends in a place's name, which people give: a key there has its modifier", () => {
  for (const text of ["Back to Plan (B)", "Back to Layout (Home)", "Back to Notes (Tab)"]) assert.deepEqual(W.splitKeys(text, true), { words: text, keys: null }, text);
  assert.deepEqual(W.splitKeys("Back to Plan (B) (⌘[)", true), { words: "Back to Plan (B)", keys: "⌘[" });
  assert.deepEqual(W.splitKeys("Back to Payments (Alt+←)", true), { words: "Back to Payments", keys: "Alt+←" });
});

test("Chinese sets its own brackets round the keys, and its own words before a place", () => {
  assert.deepEqual(W.splitKeys("关闭（Esc）"), { words: "关闭", keys: "Esc" });
  assert.deepEqual(W.splitKeys("延後（S）", true), { words: "延後", keys: "S" });
  for (const text of ["维生素（B）", "笔记（3）", "关闭（Esc)"]) assert.deepEqual(W.splitKeys(text), { words: text, keys: null }, text);
  // Where the app speaks no Chinese, those brackets are in a name a person gave, whole.
  for (const text of ["复盘（B）", "关闭（Esc）"]) assert.deepEqual(W.splitKeys(text, true, false), { words: text, keys: null }, text);
  assert.deepEqual(W.splitKeys("Snooze (S)", true, false), { words: "Snooze", keys: "S" });
  assert.deepEqual(W.splitKeys("返回 Plan (B)", true), { words: "返回 Plan (B)", keys: null });
});

// ------------------------------------------------------------------ styles
test("no stylesheet asks what a title says: the host blanks it under the pointer, and the page would move", () => {
  const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
  const TITLED = /\[\s*title\s*(?:[~|^$*]?=|\])/i;
  for (const css of ['.a[title]{}', '.a:not([title^="Rev "]){}', ".a[ title = x ]{}", "[title*='x']{}"]) assert.match(css, TITLED);
  for (const css of ["[data-title]{}", ".a[aria-label=title]{}", ".title{}"]) assert.doesNotMatch(css, TITLED);
  const sheets = readdirSync(SRC, { recursive: true }).filter((f) => f.endsWith(".css"));
  assert.ok(sheets.length > 50, `only ${sheets.length} stylesheets found`);
  const wrong = sheets.flatMap((f) => {
    const css = readFileSync(join(SRC, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
    return css.split("\n").flatMap((l, i) => (TITLED.test(l) ? [`${f}:${i + 1}`] : []));
  });
  assert.deepEqual(wrong, [], "select on a data attribute of its own instead");
});

// ------------------------------------------------------------------ timing
/** The timing over a clock moved by hand, and a stage that writes down what it was told. */
function rig({ refuse = () => false } = {}) {
  let now = 1000;
  let n = 0;
  const timers = new Map();
  const log = [];
  const t = T.tipTiming(
    {
      open: (tip, { by, still }) => (refuse(tip) ? false : (log.push(`open ${tip.el} ${by}${still ? " still" : ""}`), true)),
      close: () => log.push("close"),
      quiet: (tip) => log.push(`quiet ${tip.el}`),
      unquiet: () => log.push("unquiet"),
    },
    { now: () => now, after: (ms, run) => (timers.set(++n, { at: now + ms, run }), n), stop: (id) => timers.delete(id) },
  );
  const pass = (ms) => {
    const end = now + ms;
    for (;;) {
      const next = [...timers].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      timers.delete(next[0]);
      now = next[1].at;
      next[1].run();
    }
    now = end;
  };
  const up = () => t.up()?.tip.el ?? null;
  return { t, pass, up, log, said: () => log.splice(0) };
}
const icon = (el, over) => ({ el, icon: true, ...over });
const text = (el, over) => ({ el, icon: false, ...over });

test("an icon's tip comes at 300ms, a text's at 450, the rail's at once", () => {
  const r = rig();
  r.t.point(icon("a"));
  r.pass(299);
  assert.equal(r.up(), null);
  r.pass(1);
  assert.equal(r.up(), "a");
  assert.ok(r.log.includes("open a pointer"), "from cold it has its motion");
  r.t.shut();
  r.t.point(text("b"));
  r.pass(449);
  assert.equal(r.up(), null);
  r.pass(1);
  assert.equal(r.up(), "b");
  r.t.shut();
  r.said();
  r.t.point(icon("home", { now: true }));
  assert.equal(r.up(), "home");
  assert.ok(r.said().includes("open home pointer still"));
});

test("a pointer that only passes over opens nothing, and moving about inside one control starts no new wait", () => {
  const r = rig();
  r.t.point(icon("a"));
  r.pass(200);
  r.t.point(icon("a"));
  r.pass(100);
  assert.equal(r.up(), "a");
  r.t.shut();
  r.t.point(icon("b"));
  r.pass(200);
  r.t.point(null);
  r.pass(1000);
  assert.equal(r.up(), null);
});

test("a text's wait starts again as the pointer moves on it; an icon's does not", () => {
  const r = rig();
  r.t.point(text("time"));
  for (let i = 0; i < 20; i++) {
    r.pass(100);
    r.t.moved();
  }
  assert.equal(r.up(), null, "words passed over slowly");
  assert.ok(!r.said().includes("quiet time"), "with their title still the app's");
  r.pass(449);
  assert.equal(r.up(), null);
  r.pass(1);
  assert.equal(r.up(), "time");
  r.t.moved();
  assert.equal(r.up(), "time", "and once up, it stays");
  r.t.shut();
  r.t.point(icon("a"));
  r.pass(200);
  r.t.moved();
  r.pass(100);
  assert.equal(r.up(), "a");
  r.t.point(null);
  r.pass(1000);
  r.t.moved();
  r.pass(1000);
  assert.equal(r.up(), null, "nothing to wait for");
});

test("warm: the next icon's comes at once while one is up or just gone; a text's never does", () => {
  const r = rig();
  r.t.point(icon("a"));
  r.pass(300);
  r.said();
  r.t.point(icon("b"));
  assert.equal(r.up(), "b");
  assert.ok(r.said().includes("open b pointer still"));
  r.t.point(null);
  r.pass(T.LEAVE_MS + 299);
  r.t.point(icon("c"));
  assert.equal(r.up(), "c", "closed under 300ms ago");
  r.t.point(null);
  r.pass(T.LEAVE_MS + 300);
  r.t.point(icon("d"));
  assert.equal(r.up(), null, "300ms after, cold again");
  r.pass(300);
  r.t.point(text("e"));
  assert.equal(r.up(), null, "the icon's is gone as the pointer is on a text");
  r.pass(450);
  assert.equal(r.up(), "e");
  r.t.point(icon("f"));
  assert.equal(r.up(), null, "a text's tip warms nothing");
});

test("a tip outlives the pointer by 100ms, and stays while the pointer is on it", () => {
  const r = rig();
  r.t.point(icon("a"));
  r.pass(300);
  r.t.point(null);
  r.pass(99);
  assert.equal(r.up(), "a");
  r.t.hold();
  r.pass(5000);
  assert.equal(r.up(), "a");
  r.t.point(null);
  r.pass(100);
  assert.equal(r.up(), null);
});

test("a press or Escape closes it, and it stays closed until the pointer leaves that control", () => {
  const r = rig();
  r.t.point(icon("a"));
  r.pass(300);
  r.t.shut(true);
  r.t.point(icon("a"));
  r.pass(5000);
  assert.equal(r.up(), null);
  r.t.point(null);
  r.t.point(icon("a"));
  assert.equal(r.up(), null, "and a press leaves nothing warm");
  r.pass(300);
  assert.equal(r.up(), "a");
  // Pressed before its tip came.
  r.t.shut();
  r.t.point(icon("b"));
  r.pass(100);
  r.t.shut(true);
  r.pass(5000);
  assert.equal(r.up(), null);
});

test("the browser's own stays away from a pressed control too, from the pointer's next move until it leaves", () => {
  const r = rig();
  r.t.point(icon("a"));
  r.pass(300);
  r.said();
  r.t.shut(true);
  assert.deepEqual(r.said(), ["close", "unquiet"], "what the press wrote is there to read");
  r.t.moved();
  r.t.moved();
  assert.deepEqual(r.said(), ["quiet a"], "once");
  r.t.shut();
  assert.deepEqual(r.said(), ["unquiet"]);
  r.t.moved();
  assert.deepEqual(r.said(), ["quiet a"], "again, the page having scrolled");
  // Its icon changed under the pointer: another part of the same control.
  r.t.point(icon("a", { from: "its new icon" }));
  assert.deepEqual(r.said(), ["quiet a"]);
  r.t.point(null);
  assert.deepEqual(r.said(), ["unquiet"]);
  r.t.moved();
  r.pass(5000);
  assert.deepEqual(r.said(), []);
});

test("the keyboard's comes at once and goes with the focus; the pointer takes over the one it rests on", () => {
  const r = rig();
  r.t.focus(icon("a"));
  assert.equal(r.up(), "a");
  assert.deepEqual(r.said(), ["open a keyboard still"], "no title is touched");
  r.t.point(null);
  r.pass(1000);
  assert.equal(r.up(), "a", "a pointer moving over nothing leaves it");
  r.t.focus(null);
  assert.equal(r.up(), null);
  r.t.focus(icon("b"));
  r.said();
  r.t.point(icon("b"));
  assert.deepEqual(r.said(), ["quiet b"]);
  r.t.point(null);
  r.pass(100);
  assert.equal(r.up(), null);
});

test("words on the screen already are kept quiet and never shown; a control that may show none is let be", () => {
  const r = rig();
  r.t.point(text("name", { shown: true }));
  assert.deepEqual(r.said(), ["quiet name"], "as the pointer lands: there is no tip to wait for");
  r.pass(5000);
  assert.deepEqual(r.said(), []);
  // From a part that has more to say, before its tip came.
  r.t.point(text("row"));
  r.pass(200);
  r.t.point(text("row", { shown: true }));
  r.pass(5000);
  assert.deepEqual(r.said(), ["unquiet", "quiet row"]);
  r.t.point(null);
  assert.deepEqual(r.said(), ["unquiet"]);
  r.t.focus(text("name", { shown: true }));
  assert.equal(r.up(), null);
  const no = rig({ refuse: () => true });
  no.t.point(icon("menu"));
  no.pass(5000);
  assert.equal(no.up(), null);
  assert.ok(!no.log.some((l) => l.startsWith("open")));
});

test("a title is the app's own until the tip comes, and the last one's goes back as the pointer moves on", () => {
  const r = rig();
  r.t.point(text("time"));
  r.pass(T.TEXT_MS - 1);
  assert.ok(!r.said().includes("quiet time"), "read under a resting pointer, it is there");
  r.t.point(text("time", { from: "a part of it" }));
  r.pass(1);
  assert.deepEqual(r.said(), ["quiet time", "open time pointer"], "blanked first, then the tip");
  assert.equal(r.t.up().tip.from, "a part of it", "from where the pointer is by then");
  r.t.point(text("name"));
  assert.deepEqual(r.said(), ["close", "unquiet"]);
});

test("every title blanked is given back however the tip goes", () => {
  for (const go of [(r) => (r.t.point(null), r.pass(100)), (r) => r.t.shut(), (r) => r.t.shut(true)]) {
    const r = rig();
    r.t.point(icon("a"));
    r.pass(300);
    go(r);
    assert.equal(r.log.at(-1), "unquiet");
  }
  const r = rig();
  r.t.point(icon("a"));
  r.pass(100);
  r.t.point(null);
  assert.equal(r.log.at(-1), "unquiet", "gone before it opened");
});

// ------------------------------------------------------------------ titles
const node = (title, parentElement = null) => {
  const a = new Map(title === null ? [] : [["title", title]]);
  return { parentElement, getAttribute: (n) => a.get(n) ?? null, setAttribute: (n, v) => void a.set(n, v), off: () => void a.delete("title"), title: () => a.get("title") ?? null };
};

test("titles are blanked from the target up, read as they were, and put back", () => {
  const k = titleKeeper();
  const row = node("Yesterday");
  const mark = node(null, row);
  const icon_ = node("Running", mark);
  k.quiet(icon_);
  assert.deepEqual([icon_.title(), mark.title(), row.title()], ["", null, ""], "blanked, never taken off, and none made");
  assert.deepEqual([k.of(icon_), k.of(mark), k.of(row)], ["Running", null, "Yesterday"]);
  // On to the row's own words: the icon's is its own again, the row's stays blank.
  k.quiet(mark);
  assert.deepEqual([icon_.title(), row.title()], ["Running", ""]);
  k.release();
  assert.equal(row.title(), "Yesterday");
});

test("a title the app writes meanwhile is the one kept; one it takes off or empties stays so", () => {
  const k = titleKeeper();
  const [changed, gone, emptied, fresh] = [node("Expand"), node("Path"), node("Old"), node(null)];
  fresh.parentElement = emptied;
  emptied.parentElement = gone;
  gone.parentElement = changed;
  k.quiet(fresh);
  changed.setAttribute("title", "Collapse");
  gone.off();
  fresh.setAttribute("title", "New");
  k.heed([changed, gone, emptied, fresh]);
  assert.deepEqual([changed.title(), k.of(changed)], ["", "Collapse"]);
  assert.deepEqual([fresh.title(), k.of(fresh)], ["", "New"]);
  k.release();
  assert.deepEqual([changed.title(), gone.title(), emptied.title(), fresh.title()], ["Collapse", null, "", "New"]);
  // Written as it closes, before anything heard of it: never written over.
  const late = node("Before");
  k.quiet(late);
  late.setAttribute("title", "After");
  k.release();
  assert.equal(late.title(), "After");
});
