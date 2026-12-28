// "Started from here" in two groups, Running and then Idle (owner: "split between Running and Idle"). The split is a
// pure rule (`thread/lineage.ts`, `splitLineageNodes`), run here; `thread/Lineage.tsx` and `thread/thread-lineage.css`
// are read for their wiring: each group its own head and count, its own "Show N more", and an empty one left out; nothing
// drawn above the groups (no sentence, no visible "Started from here" heading).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inEnglish } from "./said.mjs";
import { load } from "./ts.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const source = (path) => readFileSync(resolve(SRC, path), "utf8");
const L = await load("thread/lineage");
const F = await load("thread/lineageFocus");
const lin = (await inEnglish("thread"))(source("thread/Lineage.tsx"));
const lrow = source("thread/LineageRow.tsx");
const css = source("thread/thread-lineage.css");

const LIVE = ["running", "queued", "starting", "stopping", "stuck", "waiting"];
const QUIET = ["idle", "done", "settled", "stopped", "answered", "sent", "ended", "failed", "timed_out", "paused"];
const row = (key, state, at = 0) => ({ key, state, at });

test("every row state falls in exactly one group: live ones in Running, the rest in Idle", () => {
  assert.deepEqual([...LIVE, ...QUIET].sort(), Object.keys(L.ROW_STATE).sort(), "the test covers every state word");
  for (const s of LIVE) {
    const { running, idle } = L.splitLineageNodes([row("a", s)]);
    assert.equal(running.length, 1, `${s} is Running`);
    assert.equal(idle.length, 0, s);
    assert.equal(L.isLive(s), true, s);
  }
  for (const s of QUIET) {
    const { running, idle } = L.splitLineageNodes([row("a", s)]);
    assert.equal(running.length, 0, `${s} is Idle`);
    assert.equal(idle.length, 1, s);
  }
  // A paused second opinion (its session kept for a follow-up) is settled: quiet, never a fault, said as Paused.
  assert.equal(L.ROW_STATE.paused, "Paused");
  assert.equal(L.isLive("paused"), false);
  assert.match(lin, /const CONSULT_STATE: Readonly<Record<string, string>> = \{[^}]*\bpaused: "paused"[^}]*\};/, "Lineage reads a paused consult as paused, never done");
  // A state the client has no word for yet is not live: Idle.
  assert.deepEqual(L.splitLineageNodes([row("a", "warm")]).idle.map((n) => n.key), ["a"]);
});

test("each group keeps the order the thread started things in, and the input is left as it was", () => {
  const rows = [row("1", "done", 1), row("2", "running", 2), row("3", "failed", 3), row("4", "queued", 4), row("5", "idle", 5), row("6", "stuck", 6)];
  const before = JSON.stringify(rows);
  const { running, idle } = L.splitLineageNodes(rows);
  assert.deepEqual(running.map((n) => n.key), ["2", "4", "6"]);
  assert.deepEqual(idle.map((n) => n.key), ["1", "3", "5"]);
  assert.equal(JSON.stringify(rows), before, "no mutation");
  assert.equal(running.length + idle.length, rows.length, "every row in one group");
  assert.equal(running[0], rows[1], "the same rows, not copies");
});

test("UX-35 (F2b): the live group is headed Running while every row runs, Active once one is queued, has no reply yet or is stuck", () => {
  assert.equal(L.lineageGroupName("running", [row("a", "running"), row("b", "starting"), row("c", "stopping")]), "Running", "pure running");
  assert.equal(L.lineageGroupName("running", [row("a", "queued"), row("b", "queued")]), "Active", "all queued");
  assert.equal(L.lineageGroupName("running", [row("a", "running"), row("b", "queued")]), "Active", "mixed");
  for (const s of ["queued", "waiting", "stuck"]) assert.equal(L.lineageGroupName("running", [row("a", s)]), "Active", s);
  assert.equal(L.lineageGroupName("idle", [row("a", "done")]), "Idle");
});

test("empty, Running only and Idle only", () => {
  assert.deepEqual(L.splitLineageNodes([]), { running: [], idle: [] });
  const live = [row("a", "running"), row("b", "waiting")];
  assert.deepEqual(L.splitLineageNodes(live), { running: live, idle: [] });
  const quiet = [row("a", "done"), row("b", "settled")];
  assert.deepEqual(L.splitLineageNodes(quiet), { running: [], idle: quiet });
});

test("a failed row in a long Idle group stays in sight; a long Running group folds on its own", () => {
  const idle = Array.from({ length: 20 }, (_, i) => row(`i${i}`, i === 17 ? "failed" : i === 19 ? "timed_out" : "done", i));
  // More live rows than a level keeps in sight (KEPT_TOP), so the Running group's own fold is really taken.
  const live = L.KEPT_TOP + 2;
  const running = Array.from({ length: live }, (_, i) => row(`r${i}`, i % 3 ? "running" : "queued", 100 + i));
  const g = L.splitLineageNodes([...idle, ...running]);
  const shownIdle = L.shownRows(g.idle, true);
  assert.ok(shownIdle.rows.some((n) => n.key === "i17") && shownIdle.rows.some((n) => n.key === "i19"), "faults never hidden behind Show N more");
  assert.equal(shownIdle.rows.length, L.SHOWN_TOP);
  assert.equal(shownIdle.hidden, 20 - L.SHOWN_TOP);
  const shownRunning = L.shownRows(g.running, true);
  assert.equal(shownRunning.rows.length + shownRunning.hidden, live);
  assert.ok(shownRunning.hidden > 0, "a long Running group folds");
  assert.equal(shownRunning.rows.length, L.KEPT_TOP, "live rows kept in sight up to KEPT_TOP");
  assert.equal(shownRunning.hidden, live - L.KEPT_TOP);
  assert.deepEqual(shownRunning.rows.map((n) => n.key), running.slice(0, L.KEPT_TOP).map((n) => n.key), "the first started, in order");
  assert.equal(L.shownRows(g.running, true, true).hidden, 0, "Show N more on Running shows every Running row");
  assert.equal(L.shownRows(g.idle, true).hidden, 20 - L.SHOWN_TOP, "Running's fold leaves Idle's as it was");
  assert.deepEqual(L.shownRows(g.idle, true, true).hidden, 0, "Show N more on Idle shows every Idle row");
});

test("LineageBody draws Running then Idle, each with its head, count and own Show N more key; an empty group is left out", () => {
  assert.match(lin, /import \{[^}]*\bsplitLineageNodes\b[^}]*\} from "\.\/lineage";/);
  assert.match(lin, /const groups = createMemo\(\(\) => splitLineageNodes\(props\.lineage\.nodes\(\)\)\);/);
  assert.match(lin, /const GROUPS = \[\s*\{ key: "running", name: "Running" \},\s*\{ key: "idle", name: "Idle" \},\s*\] as const;/, "Running first");
  assert.match(lin, /<Show when=\{groups\(\)\[g\(\)\.key\]\.length > 0\}>/, "a group with no rows has no head");
  assert.match(lin, /<div class="lnb-grp" data-group=\{g\(\)\.key\}>/);
  // UX-35 (F2b): the live group's word is read from its rows (Running, or Active while one only waits).
  assert.match(lin, /<h3 class="lnb-gh" tabindex="-1">\s*<span id=\{`\$\{props\.scope\}-\$\{g\(\)\.key\}`\}>\{lineageGroupName\(g\(\)\.key, groups\(\)\[g\(\)\.key\]\)\}<\/span>\s*<span class="lnb-gn num">\{groups\(\)\[g\(\)\.key\]\.length\}<\/span>/);
  // m7: the list is named by the head's word (aria-labelledby), not a second copy of it, nor the word and count run together.
  assert.match(lin, /<LineageLevel nodes=\{groups\(\)\[g\(\)\.key\]\} depth=\{1\} parent=\{g\(\)\.key\} ctx=\{ctx\} labelledby=\{`\$\{props\.scope\}-\$\{g\(\)\.key\}`\} \/>/, "Show N more keyed by the group");
  assert.doesNotMatch(lin, /label=\{g\(\)\.name\}/);
  assert.match(lrow, /labelledby\?: string/);
  assert.match(lrow, /<ul class=\{props\.depth > 1 \? "lnl lnl-in" : "lnl"\} id=\{props\.id\} aria-labelledby=\{props\.labelledby\}>/);
  assert.doesNotMatch(lin, /<LineageLevel nodes=\{props\.lineage\.nodes\(\)\}/, "no flat list left");
  // Nothing started: the skeleton or the one line, with no empty group heads.
  assert.match(lin, /<Show when=\{props\.lineage\.nodes\(\)\.length > 0\} fallback=\{<Show when=\{props\.lineage\.loading\(\)\} fallback=\{<p class="lnb-nil q">Nothing started from here yet\.<\/p>\}>/);
  assert.ok(lin.indexOf("Nothing started from here yet.") < lin.indexOf('class="lnb-grp"'));
  // Nothing above the groups: no sentence and no visible "Started from here" heading (owner: remove the lines above
  // Running/Idle). Started by is as it was; the sentence is gone from lineage.ts too.
  assert.doesNotMatch(lin, /lnb-sum|lineageSentence|const sentence/);
  assert.equal(L.lineageSentence, undefined, "no sentence left to draw");
  assert.doesNotMatch(css, /\.lnb-sum\b/);
  assert.doesNotMatch(lin, />\s*Started from here\s*</, "no visible Started from here heading");
  assert.doesNotMatch(lin, /`\$\{props\.scope\}-from`/);
  assert.match(lin, /<section class="lnb-sec" data-sec="from" tabindex="-1" aria-label="Started from here"/, "named for assistive tech only");
  assert.match(lin, /<h3 class="lnb-h" id=\{`\$\{props\.scope\}-by`\}>\s*Started by\s*<\/h3>/);
  // The group heads sit at Started by's level: both are h3 under the panel's h2, never an h4 with no h3 above it.
  assert.doesNotMatch(lin, /<h4\b/, "no h4 left in the body");
  assert.match(css, /^\.lnb-h\{/m, "the head rule stays for Started by");
});

test("the groups' look: monochrome tokens, a hairline only between two groups, tabular counts", () => {
  assert.match(css, /\.lnb-grp\{display:grid;gap:2px;min-width:0\}/);
  assert.match(css, /\.lnb-grp\+\.lnb-grp\{margin-top:6px;padding-top:8px;border-top:1px solid var\(--u-rule,var\(--line\)\)\}/);
  // m5: the count ends where the rows' state words do, past the disclosure's room (32px, 44px under a finger and on a phone).
  assert.match(css, /\.lnb-gh\{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin:0;padding:4px 8px 2px;padding-inline-end:calc\(8px \+ var\(--u-tap,32px\)\);font:var\(--u-t-small,500 12px\/16px var\(--u-sans\)\);color:var\(--u-text-2,var\(--text-2\)\)\}/);
  assert.match(css, /\.lnr-r\{display:grid;grid-template-columns:minmax\(0,1fr\) var\(--u-tap,32px\);/, "the row's disclosure room is the same measure");
  assert.match(css, /\.lnr-b\{[^}]*padding:6px 8px;/, "and its state word ends 8px before it");
  assert.match(css, /\.phn \.lnr-r\{grid-template-columns:minmax\(0,1fr\) 44px\}/);
  assert.match(css, /\.phn \.lnb-gh\{padding-inline-end:52px\}/, "44px and 8px on the phone");
  assert.match(css, /\.lnb-grp\[data-group="running"\] \.lnb-gh\{color:var\(--u-text,var\(--text\)\)\}/, "Running a step brighter than Idle");
  assert.match(css, /\.lnb-gn\{color:var\(--u-text-2,var\(--text-2\)\);font-variant-numeric:tabular-nums\}/);
  const rules = css.split("\n").filter((l) => /^\.lnb-g/.test(l)).join("\n");
  assert.doesNotMatch(rules, /#[0-9a-f]{3,8}\b|rgb|hsl|--u-fault|--fault/i, "no hue on the group heads");
});

// ── m1: focus kept when the row it was on leaves the page ───────────────────────────────────────────────────────────

const node = (key, state, children = []) => ({ key, state, at: 0, children });
const ORDER = ["running", "idle"];
/** A page of the lineage as `restoreLineageFocus` reads it: the selectors that find something, and what was focused. */
const page = (drawn) => {
  const focused = [];
  return { focused, root: { querySelector: (sel) => (drawn.includes(sel) ? { focus: () => focused.push(sel) } : null) } };
};
const own = (key) => `li.lnr[data-key="${key}"] > .lnr-r > :is(a, button).lnr-b`;
const toggle = (key) => `li.lnr[data-key="${key}"] > .lnr-r > button.lnr-x`;
const head = (g) => `.lnb-grp[data-group="${g}"] > .lnb-gh`;
const FROM = `.lnb-sec[data-sec="from"]`;

test("m1: a row that moved from Running to Idle keeps focus, on the same target", () => {
  const before = L.splitLineageNodes([node("thr:a", "running"), node("thr:b", "running"), node("thr:c", "idle")]);
  assert.deepEqual(before.running.map((n) => n.key), ["thr:a", "thr:b"]);
  // thr:a went idle: it is in Idle now.
  const after = L.splitLineageNodes([node("thr:a", "idle"), node("thr:b", "running"), node("thr:c", "idle")]);
  const plan = F.focusPlan({ key: "thr:a", part: "row" }, after, ORDER);
  assert.deepEqual(plan, { rows: ["thr:a"], groups: ["idle", "running"] }, "its own group's head before the other's");
  const p = page([own("thr:a"), toggle("thr:a"), head("idle"), head("running"), FROM]);
  assert.equal(F.restoreLineageFocus(p.root, { key: "thr:a", part: "row" }, plan), own("thr:a"));
  assert.deepEqual(p.focused, [own("thr:a")], "one focus, on the row's own link");
  const q = page([own("thr:a"), toggle("thr:a")]);
  F.restoreLineageFocus(q.root, { key: "thr:a", part: "toggle" }, plan);
  assert.deepEqual(q.focused, [toggle("thr:a")], "the disclosure, when focus was on it");
  // A row with no target of its own (where the member is) and no disclosure: the head of the group it moved to.
  const r = page([head("idle"), head("running")]);
  assert.equal(F.restoreLineageFocus(r.root, { key: "thr:a", part: "row" }, plan), head("idle"));
});

test("m1: and the other way, Idle to Running; a row folded behind Show N more gives focus to its group's head", () => {
  const after = L.splitLineageNodes([node("thr:a", "running"), node("thr:c", "idle")]);
  const plan = F.focusPlan({ key: "thr:a", part: "row" }, after, ORDER);
  assert.deepEqual(plan, { rows: ["thr:a"], groups: ["running", "idle"] });
  const p = page([head("running"), head("idle"), FROM]);
  assert.equal(F.restoreLineageFocus(p.root, { key: "thr:a", part: "row" }, plan), head("running"), "not drawn: its new group's head");
});

test("m1: a row inside one that moved goes back to itself, else the nearest row above it still drawn", () => {
  const after = L.splitLineageNodes([node("thr:p", "idle", [node("run:k", "done", [node("job:j", "done")])])]);
  const plan = F.focusPlan({ key: "job:j", part: "toggle" }, after, ORDER);
  assert.deepEqual(plan, { rows: ["job:j", "run:k", "thr:p"], groups: ["idle"] }, "itself, then up its way, then its head");
  // The branch it was in starts closed now that it is settled: thr:p is drawn, run:k and job:j are not.
  const p = page([own("thr:p"), toggle("thr:p"), head("idle")]);
  assert.equal(F.restoreLineageFocus(p.root, { key: "job:j", part: "toggle" }, plan), own("thr:p"), "the row above by its own target, never its disclosure");
  assert.deepEqual(F.focusSelectors({ key: "job:j", part: "toggle" }, plan).slice(0, 4), [toggle("job:j"), own("job:j"), own("run:k"), own("thr:p")]);
});

test("m1: a row that went (archived), or a group left empty: the first head still drawn, else the Started from here section", () => {
  const after = L.splitLineageNodes([node("thr:c", "idle")]);
  const plan = F.focusPlan({ key: "thr:gone", part: "row" }, after, ORDER);
  assert.deepEqual(plan, { rows: [], groups: ["idle"] }, "Running is empty, so not drawn: Idle's head");
  const p = page([head("idle"), FROM]);
  assert.equal(F.restoreLineageFocus(p.root, { key: "thr:gone", part: "row" }, plan), head("idle"));
  const none = F.focusPlan({ key: "thr:gone", part: "row" }, L.splitLineageNodes([]), ORDER);
  assert.deepEqual(none, { rows: [], groups: [] });
  const q = page([FROM]);
  assert.equal(F.restoreLineageFocus(q.root, { key: "thr:gone", part: "row" }, none), FROM, "nothing started any more: the section itself");
  assert.equal(F.restoreLineageFocus(page([]).root, { key: "thr:gone", part: "row" }, none), null, "nothing drawn: nothing focused");
});

test("m1: keys are quoted in selectors, whatever they hold", () => {
  assert.deepEqual(F.pathTo("x", []), null);
  const sel = F.focusSelectors({ key: 'a"b\\c', part: "row" }, { rows: ['a"b\\c'], groups: [] })[0];
  assert.equal(sel, 'li.lnr[data-key="a\\"b\\\\c"] > .lnr-r > :is(a, button).lnr-b');
});

test("m1: LineageBody keeps the spot, lets it go when focus leaves, and puts focus back after the groups change", () => {
  assert.match(lin, /import \{ focusPlan, restoreLineageFocus, spotAfterRedraw, spotOnFocusIn, spotOnFocusOut, spotOnGroups \} from "\.\/lineageFocus";/);
  assert.match(lin, /<div class="lnb" ref=\{\(el\) => \(body = el\)\} onFocusIn=\{onFocusIn\} onFocusOut=\{onFocusOut\}>/);
  // Each step of the spot's life is the pure one in lineageFocus.ts (run below), never a rule of its own here.
  assert.match(lin, /spot = spotOnFocusIn\(e\.target as HTMLElement\);/);
  assert.match(lin, /spot = spotOnFocusOut\(spot, el, !!\(at && body\?\.contains\(at\)\)\);/);
  assert.match(lin, /createEffect\(groups, \(\) =>\s*queueMicrotask\(\(\) => \{/);
  assert.match(lin, /const next = spotOnGroups\(spot, !at \|\| at === document\.body\);\s*spot = next\.spot;/);
  assert.match(lin, /focusPlan\(s, groups\(\), GROUPS\.map\(\(g\) => g\.key\)\)/);
  assert.doesNotMatch(lin, /\.isConnected/, "whether the spot's element is on the page is read in lineageFocus.ts alone");
  // A fold or Show N more: drawn at once, then a spot whose element went is let go.
  assert.match(lin, /const redrawn = \(\) => \{\s*flush\(\);\s*spot = spotAfterRedraw\(spot\);\s*\};/);
  assert.match(lin, /toggle: \(key\) => \{\s*setLeft\([\s\S]*?\}\);\s*redrawn\(\);\s*\},/);
  assert.match(lin, /showAll: \(key\) => \{\s*setAll\(\(was\) => new Set\(\[\.\.\.was, key\]\)\);\s*redrawn\(\);\s*\},/);
  // The targets it may land on: each row by its key, the group heads and Started from here, which take focus by script only.
  assert.match(lrow, /<li class="lnr" data-key=\{n\(\)\.key\} data-kind=\{n\(\)\.kind\}/);
  assert.match(lin, /<section class="lnb-sec" data-sec="from" tabindex="-1"/);
  assert.equal(F.focusSelectors({ key: "x", part: "row" }, { rows: [], groups: [] }).at(-1), FROM, "the last fallback is the section");
  assert.match(css, /\.lnl-all:focus-visible,\.lnb-gh:focus-visible,\.lnb-sec\[data-sec="from"\]:focus-visible\{outline:2px solid/);
  assert.match(css, /^\.lnb-gh:focus:not\(:focus-visible\),\.lnb-sec\[data-sec="from"\]:focus:not\(:focus-visible\)\{outline:0\}/m);
  // Started by's head (and the find panel's, which shares its class) takes no focus: no tabindex, so no focus rule.
  assert.doesNotMatch(css, /\.lnb-h:focus/);
  assert.doesNotMatch(lin, /class="lnb-h"[^>]*tabindex/);
  assert.doesNotMatch(source("thread/search/SearchSidePanel.tsx"), /class="lnb-h[^"]*"[^>]*tabindex/);
  // m4: the level key comment names the groups.
  assert.match(lrow, /by its parent's key \("running" or "idle" for a group of "Started from here"\)/);
});

// ── P2-1 (Step 3 audit #23914): the spot's lifecycle, run ──────────────────────────────────────────────────────────

/** A focused element as the lifecycle reads it: its classes, the row and group it is in, and whether it is on the page. */
const el = (cls, { key, group } = {}) => {
  const classes = new Set(cls.split(" "));
  return {
    isConnected: true,
    matches: (sel) => sel.split(",").some((s) => classes.has(s.trim().replace(/^\./, ""))),
    closest: (sel) => (sel === "li.lnr[data-key]" ? (key ? { dataset: { key } } : null) : sel === ".lnb-grp" ? (group ? { dataset: { group } } : null) : null),
    classList: { contains: (c) => classes.has(c) },
  };
};

test("P2-1: a spot is held only for a row's own targets, never a nested Show N more", () => {
  assert.equal(F.SPOT_TARGETS, ".lnr-b, .lnr-x, .lnr-more");
  const b = el("lnr-b", { key: "thr:a", group: "idle" });
  assert.deepEqual(F.spotOnFocusIn(b), { key: "thr:a", part: "row", group: "idle", el: b });
  const x = el("ib lnr-x", { key: "thr:a", group: "running" });
  assert.deepEqual(F.spotOnFocusIn(x), { key: "thr:a", part: "toggle", group: "running", el: x });
  const more = el("lk lnr-more", { key: "thr:a", group: "idle" });
  assert.equal(F.spotOnFocusIn(more)?.part, "row", "its N more inside is the row's own");
  // "Show N more" of a level inside a row: in the row's <li>, but not the row.
  assert.equal(F.spotOnFocusIn(el("lk lnl-all", { key: "thr:a", group: "idle" })), null);
  assert.equal(F.spotOnFocusIn(el("lnb-gh", { group: "idle" })), null, "a group's head holds no spot");
  assert.equal(F.spotOnFocusIn(el("lnr-b")), null, "no row key: no spot");
  // A row of Started by is in no group: its spot names none.
  assert.equal("group" in F.spotOnFocusIn(el("lnr-b", { key: "thr:up" })), false);
});

test("P2-1: focus leaving lets the spot go only when its element is still on the page and focus went outside", () => {
  const b = el("lnr-b", { key: "thr:a", group: "idle" });
  const spot = F.spotOnFocusIn(b);
  assert.equal(F.spotOnFocusOut(spot, b, false), null, "left for somewhere else");
  assert.equal(F.spotOnFocusOut(spot, b, true), spot, "moved within the lineage: the next focusin sets it");
  assert.equal(F.spotOnFocusOut(spot, el("lnr-b", { key: "thr:b" }), false), spot, "another element's focusout");
  b.isConnected = false;
  assert.equal(F.spotOnFocusOut(spot, b, false), spot, "its element was taken off the page: kept to put focus back");
  assert.equal(F.spotOnFocusOut(null, b, false), null);
});

test("P2-1: a gone spot is used up at the next groups change, wherever focus is, and never fires later", () => {
  const b = el("lnr-b", { key: "thr:a", group: "running" });
  let spot = F.spotOnFocusIn(b);
  // Still on the page: kept, nothing put back.
  assert.deepEqual(F.spotOnGroups(spot, true), { spot, restore: null });
  // Taken off the page while the member had put focus elsewhere (the composer): used up, nothing moved.
  b.isConnected = false;
  let next = F.spotOnGroups(spot, false);
  assert.deepEqual(next, { spot: null, restore: null });
  spot = next.spot;
  // Later, focus back on the body and the groups change again: the old spot is gone, so focus is left alone.
  next = F.spotOnGroups(spot, true);
  assert.deepEqual(next, { spot: null, restore: null });
});

test("P2-1: Running to Idle and an archived row still put focus back, once", () => {
  // Running to Idle: the row's link is drawn anew in Idle; focus fell to the body.
  const b = el("lnr-b", { key: "thr:a", group: "running" });
  const spot = F.spotOnFocusIn(b);
  b.isConnected = false;
  const next = F.spotOnGroups(spot, true);
  assert.equal(next.spot, null, "used up");
  assert.equal(next.restore, spot);
  const after = L.splitLineageNodes([node("thr:a", "idle"), node("thr:b", "running")]);
  const p = page([own("thr:a"), head("idle"), head("running")]);
  assert.equal(F.restoreLineageFocus(p.root, next.restore, F.focusPlan(next.restore, after, ORDER)), own("thr:a"));
  assert.deepEqual(F.spotOnGroups(next.spot, true), { spot: null, restore: null }, "never again");
  // Archived from Idle: the head of Idle, the group it was in, though Running is drawn first.
  const c = el("lnr-b", { key: "thr:c", group: "idle" });
  const gone = F.spotOnFocusIn(c);
  c.isConnected = false;
  const g = F.spotOnGroups(gone, true).restore;
  const q = page([head("running"), head("idle"), FROM]);
  assert.equal(F.restoreLineageFocus(q.root, g, F.focusPlan(g, after, ORDER)), head("idle"));
});

test("P2-1: a fold or Show N more that took the spot's element lets it go; one still drawn is kept", () => {
  const inner = el("lnr-b", { key: "job:j", group: "idle" });
  const spot = F.spotOnFocusIn(inner);
  assert.equal(F.spotAfterRedraw(spot), spot);
  // Safari: the ancestor's disclosure was clicked without taking focus; its branch folded with focus still inside.
  inner.isConnected = false;
  assert.equal(F.spotAfterRedraw(spot), null);
  assert.equal(F.spotAfterRedraw(null), null);
});

test("Minor 1: a row that went lands on the head of the group it was in, when that is still drawn", () => {
  const after = L.splitLineageNodes([node("thr:b", "running"), node("thr:c", "idle")]);
  assert.deepEqual(F.focusPlan({ key: "thr:gone", part: "row", group: "idle" }, after, ORDER), { rows: [], groups: ["idle", "running"] });
  assert.deepEqual(F.focusPlan({ key: "thr:gone", part: "row", group: "running" }, after, ORDER), { rows: [], groups: ["running", "idle"] });
  // Its group went with it: the first still drawn. No group (a row of Started by): as drawn.
  const idleOnly = L.splitLineageNodes([node("thr:c", "idle")]);
  assert.deepEqual(F.focusPlan({ key: "thr:gone", part: "row", group: "running" }, idleOnly, ORDER), { rows: [], groups: ["idle"] });
  assert.deepEqual(F.focusPlan({ key: "thr:gone", part: "row" }, after, ORDER), { rows: [], groups: ["running", "idle"] });
  // A row still drawn: the group it is in now, whatever it was in.
  assert.deepEqual(F.focusPlan({ key: "thr:c", part: "row", group: "running" }, after, ORDER), { rows: ["thr:c"], groups: ["idle", "running"] });
});

test("Minor 2: LineageLevel takes no label of its own: its list is named by its group's head", () => {
  assert.doesNotMatch(lrow, /label\?: string/);
  assert.doesNotMatch(lrow, /aria-label=\{props\.label\}/);
});

test("Minor 3: a group's head leaves room for the disclosure on its inline end, right to left too", () => {
  assert.match(css, /\.lnb-gh\{[^}]*padding:4px 8px 2px;padding-inline-end:calc\(8px \+ var\(--u-tap,32px\)\)/);
  assert.doesNotMatch(css, /\.lnb-gh\{[^}]*padding:4px calc\(/);
});
