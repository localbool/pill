// The sidebar as the member shapes it, its pure parts: the column's width and folding (`shell/sidebarResize`), and
// threads in the member's own order with pinned ones first and when each last took a turn (`shell/threadOrder`).

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const R = await load("shell/sidebarResize");
const T = await load("shell/threadOrder");
const L = await load("thread/sidePanel");

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** A Storage stand-in; `broken` throws on every call, as a locked-down browser's does. */
function storage(broken = false) {
  const m = new Map();
  const no = () => {
    throw new Error("denied");
  };
  return broken
    ? { getItem: no, setItem: no, removeItem: no }
    : { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m };
}

// ------------------------------------------------------------------ sidebarResize

test("the column's width is clamped to its bounds, and leaves the main pane 320px past the rail, gaps and padding", () => {
  assert.equal(R.clampSidebarWidth(232, 1440), 232);
  assert.equal(R.clampSidebarWidth(100, 1440), R.MIN_COL_W);
  assert.equal(R.clampSidebarWidth(900, 1440), R.MAX_COL_W);
  // 800 wide is a tablet: the rail, two 20px gaps and 16px of padding, then 320 for the main pane: 372 at most.
  assert.equal(R.reservedWidth(800), 52 + 40 + 16);
  assert.equal(R.maxSidebarWidth(800), 800 - 108 - 320);
  assert.equal(R.clampSidebarWidth(470, 800), 372);
  // 600 wide (no gaps): 600 - 68 - 320.
  assert.equal(R.maxSidebarWidth(600), 212);
  // Too narrow for any more: never under the narrowest.
  assert.equal(R.clampSidebarWidth(300, 520), R.MIN_COL_W);
  assert.equal(R.maxSidebarWidth(400), R.MIN_COL_W);
  // Not a number: the window's default.
  assert.equal(R.clampSidebarWidth(Number.NaN, 1440), 288);
  assert.equal(R.clampSidebarWidth(Number.NaN, 834), R.DEFAULT_COL_W);
  assert.equal(R.clampSidebarWidth(250.6, 1440), 251);
  // A drag may go wider than the default's cap, up to 560.
  assert.equal(R.MAX_COL_W, 560);
  assert.equal(R.clampSidebarWidth(560, 2560), 560);
  assert.equal(R.clampSidebarWidth(561, 2560), 560);
});

test("a file fits beside its thread by the pane there is once the column is back, not the whole window an Expanded file has", () => {
  const pane = (vw) => vw - R.columnTakes(vw, R.defaultSidebarWidth(vw));
  assert.deepEqual([834, 1180, 1199, 1200, 1440].map(pane), [510, 852, 867, 908, 1100]);
  // From 900 (`fileMode`): never on an iPad on its side, though its folded pane is 1180.
  assert.deepEqual([834, 1180, 1199, 1200, 1440].map((vw) => L.fileMode(pane(vw), false)), ["over", "over", "over", "beside", "beside"]);
  // A column the member drew wide takes more: 480 of 1300.
  assert.equal(L.fileMode(1300 - R.columnTakes(1300, 480), false), "over");
});

test("until the member sets a width, the column takes a fifth of the window: never under 232 nor over 480, and leaves the main pane room", () => {
  assert.equal(R.DEFAULT_COL_RATIO, 0.2);
  assert.equal(R.DEFAULT_COL_MAX, 480);
  const want = { 680: 232, 834: 232, 1024: 232, 1160: 232, 1200: 240, 1280: 256, 1440: 288, 1512: 302, 1728: 346, 1920: 384, 2400: 480, 2560: 480, 3440: 480 };
  for (const [vw, w] of Object.entries(want)) assert.equal(R.defaultSidebarWidth(Number(vw)), w, `${vw}px`);
  // Not a window width: as at 1440.
  assert.equal(R.defaultSidebarWidth(Number.NaN), 288);
  for (let vw = 601; vw <= 3840; vw += 7) {
    const w = R.defaultSidebarWidth(vw);
    assert.ok(w >= R.MIN_COL_W && w <= R.DEFAULT_COL_MAX, `${vw}px: ${w}`);
    assert.ok(vw - R.reservedWidth(vw) - w >= R.MIN_MAIN_W || w === R.MIN_COL_W, `${vw}px: column ${w}`);
  }
});

test("whatever the window, the widest column leaves the main pane its 320 wherever it can", () => {
  for (let vw = 601; vw <= 2560; vw += 7) {
    const w = R.clampSidebarWidth(R.MAX_COL_W, vw);
    const main = vw - R.reservedWidth(vw) - w;
    assert.ok(main >= R.MIN_MAIN_W || w === R.MIN_COL_W, `${vw}px: column ${w}, main ${main}`);
  }
});

test("a window grown narrower draws the kept width narrower, and wider again once it grows back", () => {
  const kept = 460;
  assert.equal(R.clampSidebarWidth(kept, 1440), 460);
  assert.equal(R.clampSidebarWidth(kept, 700), 700 - 68 - 320);
  assert.ok(700 - R.reservedWidth(700) - R.clampSidebarWidth(kept, 700) >= R.MIN_MAIN_W);
  assert.equal(R.clampSidebarWidth(kept, 1440), 460, "the kept width is back");
});

test("dragging the edge: the width it had plus the pointer's move; held at its narrowest, then folded once pushed in a lot", () => {
  const at = (w) => R.edgeDrag(w, 1440);
  assert.deepEqual(at(300), { collapsed: false, collapsing: false, width: 300 });
  assert.deepEqual(at(180), { collapsed: false, collapsing: false, width: 180 });
  // Between the narrowest (180) and the fold (110): held at 180, dimmed.
  assert.deepEqual(at(179), { collapsed: false, collapsing: true, width: 180 });
  assert.deepEqual(at(110), { collapsed: false, collapsing: true, width: 180 });
  // Under 110: folds.
  assert.equal(at(109).collapsed, true);
  assert.equal(at(-40).collapsed, true);
  // Dragged back out before letting go: open again.
  assert.equal(at(200).collapsed, false);
  assert.equal(at(5000).width, R.MAX_COL_W);
});

test("pulling the folded column out: open once past 140px, its edge under the pointer, past any gap", () => {
  assert.deepEqual(R.edgePull(139, 1440), { open: false, width: R.MIN_COL_W });
  assert.deepEqual(R.edgePull(140, 1440), { open: true, width: R.MIN_COL_W });
  assert.deepEqual(R.edgePull(400, 1440), { open: true, width: 348 });
  assert.deepEqual(R.edgePull(1400, 1440), { open: true, width: R.MAX_COL_W });
  // A tablet's 20px gap after the rail.
  assert.deepEqual(R.edgePull(400, 1000), { open: true, width: 328 });
  assert.deepEqual(R.edgePull(1400, 800), { open: true, width: 372 });
});

test("a phone on its side: the notch's room each side of the frame comes out of the column's widest, never the pane's 320px (#24805 N5)", () => {
  // An iPhone on its side, 844 wide with 59px kept each side: the frame has 726px, the tablet's 20px gaps still apply
  // (the window's own width decides them, as the media queries do).
  assert.equal(R.reservedWidth(844, 118), 52 + 40 + 16 + 118);
  assert.equal(R.maxSidebarWidth(844, 118), 298);
  assert.equal(R.maxSidebarWidth(844), 416, "a browser's tab keeps its widest");
  assert.equal(R.clampSidebarWidth(560, 844, 118), 298, "a kept width is drawn narrower while sideways");
  assert.deepEqual(R.splitterKey("End", false, 232, 844, 118), { width: 298 });
  assert.deepEqual(R.splitterKey("ArrowRight", true, 280, 844, 118), { width: 298 });
  assert.equal(R.edgeDrag(5000, 844, 118).width, 298, "a drag to the stop");
  assert.deepEqual(R.edgePull(700, 844, 118), { open: true, width: 298 }, "a pull past it");
  assert.deepEqual(R.pullRelease(4, 4, 844, 460, 118), { collapsed: false, width: 298 });
  assert.equal(R.defaultSidebarWidth(844, 118), R.DEFAULT_COL_W, "the default is unchanged there");
  // An Android phone's one 48px cutout.
  assert.equal(R.maxSidebarWidth(851, 48), 851 - 156 - 320);
  // Whatever the window and the insets, an open column leaves the pane its 320px inside the frame, or is at its narrowest.
  for (const vw of [740, 812, 844, 852, 896, 932]) {
    for (const s of [0, 48, 100, 118, 124]) {
      const w = R.clampSidebarWidth(R.MAX_COL_W, vw, s);
      assert.ok(vw - R.reservedWidth(vw, s) - w >= R.MIN_MAIN_W || w === R.MIN_COL_W, `${vw}px, ${s}px of insets: column ${w}`);
    }
  }
  // Nothing that is no number moves the budget.
  assert.equal(R.reservedWidth(844, Number.NaN), R.reservedWidth(844));
});

test("letting a pull go: a click opens at the kept width, a short pull snaps back, a long one opens where let go", () => {
  assert.deepEqual(R.pullRelease(4, 4, 1440, 300), { collapsed: false, width: 300 });
  assert.deepEqual(R.pullRelease(4, 10, 1440, 300), { collapsed: false, width: 300 }, "6px is still a click");
  assert.deepEqual(R.pullRelease(4, 11, 1440, 300), { collapsed: true, width: 300 });
  assert.deepEqual(R.pullRelease(4, 120, 1440, 300), { collapsed: true, width: 300 });
  assert.deepEqual(R.pullRelease(4, 352, 1440, 300), { collapsed: false, width: 300 });
  assert.deepEqual(R.pullRelease(4, 452, 1440, 300), { collapsed: false, width: 400 });
  // The kept width drawn as the window allows.
  assert.deepEqual(R.pullRelease(4, 4, 700, 460), { collapsed: false, width: 312 });
});

test("the splitter's keys step the width, fold it, or do nothing", () => {
  assert.deepEqual(R.splitterKey("ArrowRight", false, 232, 1440), { width: 248 });
  assert.deepEqual(R.splitterKey("ArrowLeft", false, 232, 1440), { width: 216 });
  assert.deepEqual(R.splitterKey("ArrowRight", true, 232, 1440), { width: 280 });
  assert.deepEqual(R.splitterKey("ArrowLeft", true, 200, 1440), { width: R.MIN_COL_W });
  assert.deepEqual(R.splitterKey("ArrowRight", true, 530, 1440), { width: R.MAX_COL_W });
  for (const k of ["Home", "Enter", " "]) assert.deepEqual(R.splitterKey(k, false, 232, 1440), { collapse: true });
  assert.deepEqual(R.splitterKey("End", false, 232, 800), { width: 372 });
  assert.equal(R.splitterKey("a", false, 232, 1440), null);
});

test("Cmd or Ctrl with a backslash folds or brings back the column, never while typing, on any keyboard layout", () => {
  assert.equal(R.isToggleShortcut({ metaKey: true, ctrlKey: false, key: "\\" }, false), true);
  assert.equal(R.isToggleShortcut({ metaKey: false, ctrlKey: true, key: "\\" }, false), true);
  assert.equal(R.isToggleShortcut({ metaKey: true, ctrlKey: false, key: "\\" }, true), false);
  assert.equal(R.isToggleShortcut({ metaKey: false, ctrlKey: false, key: "\\" }, false), false);
  // A layout where the key gives another character (or the backslash needs Option/AltGr): by the key's place.
  assert.equal(R.isToggleShortcut({ metaKey: true, ctrlKey: false, key: "#", code: "Backslash" }, false), true);
  assert.equal(R.isToggleShortcut({ metaKey: true, ctrlKey: false, key: "/", code: "Slash" }, false), false);
});

test("the width and the fold are kept, and folding keeps the width", () => {
  const s = storage();
  // None chosen yet: no width, so the column takes the window's default.
  assert.deepEqual(R.loadSidebar(s), { width: null, collapsed: false });
  R.saveSidebarWidth(s, 312.4);
  R.saveSidebarCollapsed(s, true);
  assert.equal(s.m.get(R.WIDTH_KEY), "312");
  assert.deepEqual(R.loadSidebar(s), { width: 312, collapsed: true });
  R.saveSidebarCollapsed(s, false);
  assert.equal(s.m.has(R.COLLAPSED_KEY), false);
  assert.deepEqual(R.loadSidebar(s), { width: 312, collapsed: false });
  // Up to 560 is kept; out of bounds or not a number: none chosen.
  R.saveSidebarWidth(s, 560);
  assert.equal(R.loadSidebar(s).width, 560);
  R.saveSidebarWidth(s, 9000);
  assert.equal(s.m.get(R.WIDTH_KEY), "560", "saved within bounds");
  s.setItem(R.WIDTH_KEY, "561");
  assert.equal(R.loadSidebar(s).width, null);
  s.setItem(R.WIDTH_KEY, "9000");
  assert.equal(R.loadSidebar(s).width, null);
  s.setItem(R.WIDTH_KEY, "179");
  assert.equal(R.loadSidebar(s).width, null);
  s.setItem(R.WIDTH_KEY, "wide");
  assert.equal(R.loadSidebar(s).width, null);
  s.setItem(R.WIDTH_KEY, "");
  assert.equal(R.loadSidebar(s).width, null);
  // Forgotten: none chosen again, the fold kept as it was.
  R.saveSidebarWidth(s, 300);
  R.saveSidebarCollapsed(s, true);
  R.clearSidebarWidth(s);
  assert.equal(s.m.has(R.WIDTH_KEY), false);
  assert.deepEqual(R.loadSidebar(s), { width: null, collapsed: true });
  assert.doesNotThrow(() => R.clearSidebarWidth(s), "forgetting twice is fine");
  // Storage that refuses: defaults, and nothing thrown.
  const broken = storage(true);
  assert.deepEqual(R.loadSidebar(broken), { width: null, collapsed: false });
  assert.doesNotThrow(() => R.saveSidebarWidth(broken, 300));
  assert.doesNotThrow(() => R.saveSidebarCollapsed(broken, true));
  assert.doesNotThrow(() => R.clearSidebarWidth(broken));
  assert.doesNotThrow(() => R.clearSidebarWidth(null));
  assert.deepEqual(R.loadSidebar(null), { width: null, collapsed: false });
});

// ------------------------------------------------------------------ threadOrder

test("when a thread last took a turn: its last turn's end, else its last line", () => {
  assert.equal(T.lastTurnAt({ last_turn: { at: 5_000 }, last_at: 9_000 }), 5_000);
  assert.equal(T.lastTurnAt({ last_turn: null, last_at: 9_000 }), 9_000);
  assert.equal(T.lastTurnAt({ last_at: 9_000 }), 9_000);
  assert.equal(T.lastTurnAt({ last_turn: { at: 0 }, last_at: 7 }), 7);
  assert.equal(T.lastTurnAt({}), 0);
});

test("how long ago, short and with no mid-dots", () => {
  const now = Date.UTC(2026, 11, 7, 14, 32);
  const ago = (ms) => T.shortAgo(now - ms, now);
  assert.equal(T.shortAgo(0, now), "");
  assert.equal(T.shortAgo(null, now), "");
  assert.equal(T.shortAgo(undefined, now), "");
  assert.equal(ago(0), "now");
  assert.equal(ago(59_000), "now");
  assert.equal(ago(MIN), "1m");
  assert.equal(ago(59 * MIN), "59m");
  assert.equal(ago(HOUR), "1h");
  assert.equal(ago(23 * HOUR), "23h");
  assert.equal(ago(DAY), "1d");
  assert.equal(ago(6 * DAY), "6d");
  assert.equal(ago(7 * DAY), "1w");
  assert.equal(ago(29 * DAY), "4w");
  assert.equal(ago(30 * DAY), "1mo");
  assert.equal(ago(364 * DAY), "12mo");
  assert.equal(ago(365 * DAY), "1y");
  assert.equal(ago(800 * DAY), "2y");
  // A clock a little behind the hub's: never a negative time.
  assert.equal(T.shortAgo(now + 5_000, now), "now");
  for (const ms of [0, MIN, HOUR, DAY, 7 * DAY, 30 * DAY, 365 * DAY]) assert.ok(!ago(ms).includes("·"));
});

test("the full moment for a tooltip", () => {
  const at = new Date(2026, 11, 7, 14, 32).getTime();
  assert.equal(T.lastTurnTitle(at), "Last turn, 7 Dec 14:32");
  assert.equal(T.lastTurnTitle(0), "");
  assert.equal(T.lastTurnTitle(NaN), "");
  // As the device's own words for the moment, all through a year and its changes of clock.
  for (let h = 0; h < 24 * 366; h += 37) {
    const d = new Date(2026, 0, 1, h, h % 60);
    assert.equal(T.lastTurnTitle(d.getTime()), `Last turn, ${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ${d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`);
  }
  assert.ok(!T.lastTurnTitle(at).includes("·"));
});

const PINNED = new Set(["p1", "p2"]);
const KEYS = ["p1", "p2", "a", "b", "c", "d"];

test("pinned and unpinned are split, each in list order", () => {
  assert.deepEqual(T.splitPinned(KEYS, PINNED), { pinned: ["p1", "p2"], unpinned: ["a", "b", "c", "d"] });
  assert.deepEqual(T.splitPinned(["a", "p2", "b"], PINNED), { pinned: ["p2"], unpinned: ["a", "b"] });
  assert.deepEqual(T.splitPinned([], PINNED), { pinned: [], unpinned: [] });
});

test("a thread moves only within its own group, and the whole group's order is what is sent", () => {
  assert.deepEqual(T.reorderWithinGroup(KEYS, PINNED, "d", "a", false), ["d", "a", "b", "c"]);
  assert.deepEqual(T.reorderWithinGroup(KEYS, PINNED, "a", "c", true), ["b", "c", "a", "d"]);
  assert.deepEqual(T.reorderWithinGroup(KEYS, PINNED, "p2", "p1", false), ["p2", "p1"]);
  // Across groups: refused.
  assert.equal(T.reorderWithinGroup(KEYS, PINNED, "a", "p1", false), null);
  assert.equal(T.reorderWithinGroup(KEYS, PINNED, "p1", "d", true), null);
  // Nothing to do, or not listed.
  assert.equal(T.reorderWithinGroup(KEYS, PINNED, "a", "a", true), null);
  assert.equal(T.reorderWithinGroup(KEYS, PINNED, "a", "b", false), null, "already before it");
  assert.equal(T.reorderWithinGroup(KEYS, PINNED, "x", "b", false), null);
});

test("Alt+Up and Alt+Down step one place within the group, never out of it", () => {
  assert.deepEqual(T.stepWithinGroup(KEYS, PINNED, "b", -1), { order: ["b", "a", "c", "d"], at: 0, of: 4 });
  assert.deepEqual(T.stepWithinGroup(KEYS, PINNED, "b", 1), { order: ["a", "c", "b", "d"], at: 2, of: 4 });
  assert.equal(T.stepWithinGroup(KEYS, PINNED, "a", -1), null, "the first unpinned does not climb into the pinned");
  assert.equal(T.stepWithinGroup(KEYS, PINNED, "p2", 1), null, "the last pinned does not drop into the rest");
  assert.deepEqual(T.stepWithinGroup(KEYS, PINNED, "p2", -1), { order: ["p2", "p1"], at: 0, of: 2 });
  assert.equal(T.stepWithinGroup(KEYS, PINNED, "x", 1), null);
});

test("every pinned thread stays drawn, with the first few others, the one on screen and any with a draft", () => {
  const many = ["p1", "p2", ...Array.from({ length: 10 }, (_, i) => `t${i}`)];
  assert.deepEqual(T.visibleThreadKeys(many, PINNED, 3, null, new Set(), false), ["p1", "p2", "t0", "t1", "t2"]);
  assert.deepEqual(T.visibleThreadKeys(many, PINNED, 3, "t8", new Set(["t5"]), false), ["p1", "p2", "t0", "t1", "t2", "t5", "t8"]);
  assert.deepEqual(T.visibleThreadKeys(many, PINNED, 3, null, new Set(), true), many);
  // Many pinned: all of them, past the limit.
  const pins = new Set(many.slice(0, 8));
  assert.deepEqual(T.visibleThreadKeys(many, pins, 2, null, new Set(), false), [...many.slice(0, 8), "t6", "t7"]);
  // A current or drafted key not in the list is not drawn.
  assert.deepEqual(T.visibleThreadKeys(["a"], new Set(), 6, "gone", new Set(["gone2"]), false), ["a"]);
});
