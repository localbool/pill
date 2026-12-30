// Outcomes put off for later are shown like any other outcome (owner's `inline_tagged`), with no page: the pickers'
// rule and labels, and how the sidebar, the project page and the pickers are wired to it. The pages themselves (three
// screens, Dark and Light) are in later-outcomes-inline.test.mjs; this half runs in CI's web app unit tests.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";
import { asEnglish } from "./i18n-english.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, "../src");
const source = (rel) => asEnglish(readFileSync(resolve(SRC, rel), "utf8"));

// ------------------------------------------------------------------ the rule and the wiring, no page

test("pickers: the open outcomes, then the later ones, each in the order given; never a settled one", async () => {
  const p = await load("outcome/pickable");
  const rows = [
    { id: "a", state: "later" },
    { id: "b", state: "open" },
    { id: "c", state: "done" },
    { id: "d", state: "open" },
    { id: "e", state: "later" },
    { id: "f", state: "dropped" },
  ];
  assert.deepEqual(p.pickableOutcomes(rows).map((o) => o.id), ["b", "d", "a", "e"]);
  assert.deepEqual(p.pickableOutcomes([]), []);
  assert.equal(p.outcomeWhere("Pill", "open"), "Pill");
  assert.equal(p.outcomeWhere("Pill", "later"), "Pill · Later");
  assert.equal(p.outcomeWhere("", "later"), "Later", "no project name: the cue alone");
});

test("pickers: @ reference, a task's Move to and a routine's outcome read every state and keep open and later", () => {
  const chips = source("attach/RefPicker.tsx");
  assert.match(chips, /useRowsLoaded\("outcome", \(\) => \(props\.open \? \{ kind: "outcome", order: \[\{ field: "rank" \}, \{ field: "created_rev" \}\] \} : null\)\)/);
  assert.match(chips, /stableOrder\(pickableOutcomes\(outcomes\.rows\(\)\), id, frozen\.outcomes\)/);
  assert.match(chips, /where: outcomeWhere\(projectName\.get\(str\(o\.project\)\) \?\? "", o\.state\)/);
  const task = source("outcome/Task.tsx");
  const menu = task.slice(task.indexOf("export function TaskMenu"));
  assert.match(menu, /where: \{ project: str\(i\(\)!\.project\) \}, order: \[\{ field: "rank" \}, \{ field: "created_rev" \}\]/);
  assert.match(menu, /const outcomes = \(\) => pickableOutcomes\(outcomeRows\(\)\);/);
  assert.match(menu, /outcomes\(\)\.filter\(\(o\) => o\.id !== i\(\)\?\.outcome\)/, "never the outcome it is in");
  const runs = source("runs/Runs.tsx");
  assert.match(runs, /where: \{ project: project\(\)! \}, order: \[\{ field: "rank" \}, \{ field: "created_rev" \}\]/);
  assert.match(runs, /pickableOutcomes\(outcomes\(\)\)\.map/);
});

test("sidebar: Later's outcomes in the one list after the ranked ones, counted in the head, no Later N row", () => {
  const sb = source("shell/Sidebar.tsx");
  const fn = sb.slice(sb.indexOf("function Outcomes("), sb.indexOf("function ProjectHead("));
  assert.match(fn, /const later = useRows\("outcome", \(\) => \(\{ kind: "outcome", where: \{ project: props\.project, parent: null, state: "later" \}, order: \[\{ field: "rank" \}, \{ field: "created_rev" \}\] \}\)\);/);
  assert.match(fn, /<HalfHead half="outcomes" count=\{open\(\)\.length \+ later\(\)\.length\}/);
  assert.match(fn, /outcomesShown\(\{ open: open\(\)\.length, later: later\(\)\.length, settled: done\(\)\.length, other: otherCount\(\) \}, hideSettled\(\)\)/);
  assert.doesNotMatch(fn, /`Later \$\{later\(\)\.length\}`/, "the jump row is gone");
  // One page for both: the later ones fill what the ranked leave of it.
  assert.match(fn, /later\(\)\.slice\(0, Math\.max\(0, limit\(\) - shown\(\)\.length\)\)/);
  const row = fn.slice(fn.indexOf('class="og og-later cpw"'));
  assert.match(row, /said=", Later"/);
  assert.match(row, /<span class="og-tag" aria-hidden="true">\s*Later\s*<\/span>/);
  assert.match(row, /screen: \{ kind: "outcome", id: id\(\) \}/, "it opens its outcome");
  assert.match(row, /<CopyIdButton id=\{id\(\)\} kind="outcome"/);
  assert.match(row, /putRef\(e, ref\(\)\)/, "a reference to a composer");
  assert.ok(row.indexOf("OUTCOME_DRAG") < 0 || row.indexOf("OUTCOME_DRAG") > row.indexOf("</li>"), "never the ranks' order drag");
  const css = source("shell/sidebar-reorder.css");
  assert.ok(css.includes(".ord li.og:not(.og-later)>.row{padding-inline-start:44px}"), "no grip's room on a later row");
  assert.match(css, /\.ord li\.og-later>\.og-tag\{position:absolute;inset-inline-end:8px;top:calc\(4px \+ var\(--row-grow,0px\)\/2\);height:24px;padding:0 4px;[^}]*color:var\(--text-2\);pointer-events:none;user-select:none\}/);
  const ux = source("design/sidebar-ux.css");
  assert.ok(ux.includes(".bd .app.r27:not(.phn)>.col ol.ord li.og-later>.og-tag{top:0;height:calc(44px + var(--row-grow,0px))}"));
  assert.ok(ux.includes(".bd .app.r27.phn>.col ol.ord li.og-later>.og-tag{top:0;height:calc(44px + var(--row-grow,0px));inset-inline-end:12px}"));
});

test("the lists that hold Later's outcomes are named for what they are, never as ranked or ordered throughout", () => {
  const sb = source("shell/Sidebar.tsx");
  const pj = source("project/Project.tsx");
  assert.match(sb, /<section aria-label="Outcomes">/);
  assert.match(pj, /<ol class="gl-l" aria-label="Outcomes">/);
  for (const s of [sb, pj]) assert.doesNotMatch(s, /aria-label="Outcomes, /);
});

test("the demo's lean seed parks one outcome, so every pass over it (layout-lint, the realistic seed) draws a Later row", () => {
  const seed = readFileSync(resolve(HERE, "../demo/seed.mjs"), "utf8");
  assert.match(seed, /later: \["[^"]+"\]/);
  assert.match(seed, /for \(const title of p\.later \?\? \[\]\)[\s\S]{0,300}cmd\("outcome\.park", \{ outcome: parked, wake: /);
});

test("project page: Later's outcomes are rows of the one list with their counts and a quiet tag; no fold", () => {
  const pj = source("project/Project.tsx");
  assert.doesNotMatch(pj, /laterOpen|pj-later|class="fold/);
  const list = pj.slice(pj.indexOf('<ol class="gl-l" aria-label="Outcomes">'), pj.indexOf("</ol>"));
  const at = list.indexOf("<For each={[...top(), ...later()]}");
  assert.ok(at > 0 && at < list.indexOf('name="Other"'), "after the ranked, before Other");
  assert.match(list, /tag=\{o\(\)\.state === "later" \? "Later" : undefined\} t=\{tallyOf\(under\(\)\(str\(o\(\)\.id\)\)\)\}/);
  assert.match(pj, /<span class="gl-t">\{lines\(props\.name\)\}<\/span>\s*<Show when=\{props\.tag\}>\{\(tag\) => <span class="gl-tag">\{tag\(\)\}<\/span>\}<\/Show>/);
  const css = source("glance/glance.css");
  assert.ok(css.includes(".gl-on{display:flex;align-items:baseline;gap:8px;min-width:0}"));
  assert.ok(css.includes(".gl-on>.gl-t{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:4;overflow-wrap:anywhere;white-space:pre-line}"), "a long name in full, four lines at most");
  assert.ok(css.includes(".gl-on>.gl-tag{flex:none;color:var(--u-text-2)}"));
  // Closed tasks are not the device's: the page never asks the hub for every one a project ever closed.
  assert.doesNotMatch(pj, /closedItems/);
});

test("pickers: a Later outcome is named so in a task's Move to and a routine's outcome; an open one is its title", async () => {
  const p = await load("outcome/pickable");
  assert.equal(p.outcomeLabel("Ship v2", "open"), "Ship v2");
  assert.equal(p.outcomeLabel("Ship v2", "later"), "Ship v2 · Later");
  assert.equal(p.outcomeLabel("Ship v2", undefined), "Ship v2");
  const task = source("outcome/Task.tsx");
  const menu = task.slice(task.indexOf("export function TaskMenu"));
  assert.match(task, /import \{ outcomeLabel, pickableOutcomes \} from "\.\/pickable";/);
  assert.match(menu, /`Move to \$\{outcomeLabel\(str\(o\(\)\.title\), o\(\)\.state\)\}`/);
  assert.doesNotMatch(menu, /Move to \$?\{str\(o\(\)\.title\)\}/, "no bare title left in Move to");
  const runs = source("runs/Runs.tsx");
  assert.match(runs, /import \{ outcomeLabel, pickableOutcomes \} from "\.\.\/outcome\/pickable";/);
  assert.match(runs, /pickableOutcomes\(outcomes\(\)\)\.map\(\(o\) => \(\{ value: str\(o\.id\), name: outcomeLabel\(str\(o\.title\), o\.state\) \}\)\)/);
});
