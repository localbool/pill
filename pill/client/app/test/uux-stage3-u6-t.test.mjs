// Unified UX, Stage 3 wave U6-T (UNIFIED_SPEC 7.10; section 9, Task 1, 3, 4 and 5): an Outcome's list and the open
// task, a task's past threads, the count on a task's row, and the Outcome's check-ins fold. Pure modules are run; the
// wiring and the stylesheets are read as source, as the app's other unit tests read them. No page is opened.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MODEL_STUBS, load } from "./ts.mjs";
import { asEnglish, englishWords } from "./i18n-english.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const source = (path) => asEnglish(readFileSync(resolve(SRC, path), "utf8"));

const past = await load("outcome/past");
const say = await load("kit/say");
const hive = await load("thread/hive-activity");
const { pastClaimsOf, pastCountOf } = await load("model", MODEL_STUBS);

const claim = (thread, ended_how, ended_at, round = 0, role = "builder") => ({ thread, role, ended_how, ended_at, round });

// ------------------------------------------------------------------ Task 3: past threads

test("Task 3: with 0, 1, 5, 6 and 8 past claims: no section, no fold, no fold, Show 1 more, Show 3 more", () => {
  const cuts = [0, 1, 5, 6, 8].map((n) => {
    const claims = pastClaimsOf({ past_claims: Array.from({ length: n }, (_, i) => claim(`thr_${i}`, "finished", 100 + i)) });
    const cut = say.folded(claims.length, false, past.PAST_SHOWN);
    return claims.length === 0 ? "no section" : cut.hidden ? say.showMore(cut.hidden) : "no fold";
  });
  assert.deepEqual(cuts, ["no section", "no fold", "no fold", "Show 1 more", "Show 3 more"]);
  // The press shows all the rest at once.
  assert.deepEqual(say.folded(8, true, past.PAST_SHOWN), { shown: 8, hidden: 0 });
});

test("Task 3: newest first, and each row says how it ended in words, never colour alone", () => {
  const rows = pastClaimsOf({ past_claims: [claim("thr_a", "finished", 100), claim("thr_b", "handed_back", 300, 2), claim("thr_c", "timed_out", 200, 1)] });
  assert.deepEqual(rows.map((r) => r.thread), ["thr_b", "thr_c", "thr_a"]);
  assert.deepEqual(past.ENDED, { finished: "Finished", stopped: "Stopped", timed_out: "Ran out of time", handed_back: "Handed back" });
  // U6-T2 R2: `stopped` covers the hub's and the system's stops too, so it never claims a person did it.
  assert.doesNotMatch(past.ENDED.stopped, /person/);
});

test("Task 3: a past thread's second line and the one name it is read as", () => {
  const c = claim("thr_b", "handed_back", 300, 2, "builder");
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  assert.equal(past.pastSecond(c, "3 h ago"), "Round 3, 3 h ago");
  assert.equal(past.pastSecond(c, "Just now"), "Round 3, just now");
  assert.equal(past.pastSecond(c, ""), "Round 3");
  assert.equal(past.pastLabel(c, "3 h ago", cap), "Builder, Round 3, 3 h ago. Handed back. Open this thread");
  // A thread or role that is gone leaves the role empty: the row still has a name.
  assert.equal(past.pastRole({ role: "" }), "Agent");
});

test("Task 3: the section is wired under Working on it, and only for a task with past threads", () => {
  const task = source("outcome/Task.tsx");
  // Direction A: unclaimed, "Working on it" (Nobody yet) follows the facts, and Past threads it; claimed, it leads.
  assert.match(task, /<Show when=\{!claimed\(\)\}>\s*<Working i=\{x\(\)\} closed=\{!owed\(\)\} \/>\s*<\/Show>\s*<PastThreads item=\{x\(\)\} \/>/);
  const sec = source("outcome/PastThreads.tsx");
  assert.match(sec, /<Show when=\{claims\(\)\.length > 0\}>/, "no heading and no None for a task no thread let go of");
  assert.match(sec, /<h3 id="tkp-h">Past threads<\/h3>/, "a section under the task's title, a level under it (M7)");
  assert.match(sec, /aria-label=\{`\$\{showMore\(cut\(\)\.hidden\)\} past threads`\}/, "the fold reads Show 3 more past threads");
  assert.match(sec, /icon=\{phone\(\) \? undefined : "i-bubble"\}/, "a bubble leads a row under a pointer, none on the phone");
  assert.match(sec, /chevron=\{!phone\(\)\}/, "on the phone the row ends in its word alone");
  assert.match(sec, /openThread\(props\.c\.thread/);
});

// ------------------------------------------------------------------ Task 4: the count on a task's row

test("Task 4: 1 past thread and 3 past threads, from the hub's past_count", () => {
  assert.equal(past.pastWords(1), "1 past thread");
  assert.equal(past.pastWords(3), "3 past threads");
  assert.equal(past.pastWords(1204), "1,204 past threads");
  assert.equal(pastCountOf({ past_count: 3 }), 3);
  assert.equal(pastCountOf({ id: "itm_old" }), 0, "a row from before the hub kept them shows no chip");
});

test("Task 4: a chip in the title's line under a pointer; the count ends line two and a chevron ends the row on the phone", () => {
  const oc = source("outcome/Outcome.tsx");
  assert.match(oc, /<Show when=\{!phone\(\) && past\(\) > 0\}[\s\S]{0,200}<span class="u-chip tkpc">\{pastWords\(past\(\)\)\}<\/span>/);
  assert.match(oc, /<Show when=\{phone\(\) && past\(\) > 0\}[\s\S]{0,300}<span class="tkkeep">[\s\S]{0,80}\{pastWords\(past\(\)\)\}/);
  assert.match(oc, /<Show when=\{phone\(\)\}>\s*<Ic i="i-chev" class="ic s tkv" \/>/);
  const css = source("design/r5a-work.css");
  assert.match(css, /\.tkl1>\.tkpc\{flex:none/, "the chip is never cut: the title gives way");
  assert.match(css, /\.tkkeep\{flex:none;white-space:pre/, "the count is whole: the words before it give way");
  assert.match(css, /html\[data-u-at="phone"\] \.s10e \.ar\.ot\{[^}]*min-height:56px/, "the kit's two-line row");
  assert.match(css, /html\[data-u-at="phone"\] \.s10e \.ar\.ot>\.l1\{[^}]*-webkit-line-clamp:2/, "a second line for the title before it is cut (A20)");
});

// ------------------------------------------------------------------ Task 1: the task screen and the Outcome's list

test("Task 1: list and task side by side from 600px of pane; the task takes seven twelfths up to the reading measure", () => {
  const css = source("design/r5a-work.css");
  assert.match(css, /@container mn \(min-width:600px\)\{\s*\.s10e \.sp\{grid-template-columns:minmax\(0,1fr\) minmax\(0,min\(100% \* 7 \/ 12,760px \+ 41px\)\)/);
  assert.match(css, /\.s10e \.itm\.tkd\{max-width:760px/);
  // Under 600px of pane the open task takes the pane alone: the shipped rule, on the same container.
  assert.match(source("design/screens.css"), /:where\(\.s10e\) \.sp>\.ls,[^{]*\{display:none\}/);
  // The list alone has no measure of its own (ruling 25).
  assert.match(source("outcome/Outcome.tsx"), /<div class="main s10e ocl">/);
});

test("Task 1 (Direction A): the task's order: title, chips, the live run when claimed, body, facts, Working on it when not, Past threads", () => {
  const task = source("outcome/Task.tsx");
  const at = (re) => {
    const m = task.search(re);
    assert.ok(m >= 0, String(re));
    return m;
  };
  const order = [/<h2 class="itt" id="itm-t"/, /<p class="num stl tkc">/, /<Show when=\{claimed\(\)\}>\s*<Working i=/, /class="ibd"/, /<dl class="u-facts tkf">/, /<Show when=\{!claimed\(\)\}>\s*<Working i=/, /<PastThreads /].map(at);
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.match(task, /<span class="tkbn">Task<\/span>\s*<button type="button" class="ib xb" aria-label="Close task"/);
  assert.match(task, /<Show when=\{closesText\(x\(\)\)\}>\s*<Field name="Closes">/, "Closes only when it has a value");
  assert.match(task, /const WORD[^\n]*get you\(\) \{ return "Waiting on you"; \}/);
  // Kept from the shipped panel: Holder, Ask before, Runs on, behind, Reopen, the Task menu.
  for (const kept of ['name="Holder"', 'name="Ask before"', 'name="Runs on"', " behind`}</span>", "Reopen", 'aria-label="Task menu"']) assert.ok(task.includes(kept), kept);
  // Working on it: one row, or Nobody yet; the state words of ruling 33.
  assert.match(task, /"Nobody yet"|>Nobody yet</);
  assert.match(task, /<ExecWhere thread=\{thread\(\)\} item=\{props\.i\} whole=\{whole\(\)\}>/, "the place is the shipped badge, drawn only where it tells something");
  assert.match(task, /props\.closed \? "Finished" : !thread\(\) \? "" : state\(\) === "running" \? "Running" : state\(\) === "queued" \? "Queued" : "Idle"/);
  // Review 2, R1: no state word while a claimed task's thread is still being read.
  assert.match(task, /trail=\{said\(\) \? <span class="tkw">\{said\(\)\}<\/span> : undefined\}/);
  assert.match(task, /label=\{`\$\{who\(\)\}\. Open its thread`\}/);
});

test("Task 1: focus goes to the task's title when it opens and back to its row when it closes (ruling 11)", () => {
  const task = source("outcome/Task.tsx");
  assert.match(task, /tabindex="-1" ref=\{\(el\) => \(heading = el\)\}/);
  assert.match(task, /e\.key !== "Escape"[\s\S]{0,300}props\.onClose\(\)/);
  const oc = source("outcome/Outcome.tsx");
  assert.match(oc, /data-item=\{str\(props\.i\.id\)\}/);
  assert.match(oc, /const row = document\.querySelector<HTMLElement>\(`\.s10e \.ar\.ot\[data-item="\$\{CSS\.escape\(was\)\}"\]`\)/);
});

test("Task 1 (P2-2): the focus goes to a title that is drawn, in every frame, and never falls to the page", () => {
  const task = source("outcome/Task.tsx");
  const open = task.slice(task.indexOf("onSettled(() => {"), task.indexOf("const owed = ()", task.indexOf("onSettled(() => {")));
  // Not only beside the list: the phone and a pane under 600px take it too, and the focus scrolls it into view.
  assert.doesNotMatch(open, /props\.wide/);
  assert.doesNotMatch(open, /preventScroll/);
  // Under 600px of pane the task's own head is hidden (screens.css), so the bar's title, which says the task, takes it.
  assert.match(open, /heading\.getClientRects\(\)\.length \? heading : null/);
  assert.match(open, /querySelector<HTMLElement>\("\.lh \.tt"\)/);
  assert.match(source("design/screens.css"), /:where\(\.s10e\) \.ih:is\(\.sp :where\(\.ih\)\)[^{]*\{display:none\}/);
  const oc = source("outcome/Outcome.tsx");
  const bar = oc.slice(oc.indexOf('<div class="main s10e tko">'), oc.indexOf('<span class="ta">'));
  assert.match(bar, /<h1\s+class="tt"\s+tabindex="-1"/, "the bar's title can take the focus");
  assert.match(bar, /e\.key !== "Escape"[\s\S]{0,120}openTask\(null\)/, "and Escape on it closes the task");
  // Closing: the row, else the head of the group that listed it, else the page's title.
  assert.match(oc, /\(row \?\? \(head \? document\.getElementById\(head\) : null\) \?\? document\.querySelector<HTMLElement>\("\.s10e h1\.tt"\)\)\?\.focus\(\)/);
  assert.match(oc, /for \(const id of ids\) homeOf\.set\(id, props\.home\)/);
  assert.equal((oc.match(/id=\{`\$\{props\.id\}-b`\}/g) ?? []).length, 2, "each group head's button has the id the focus goes back to");
  assert.match(oc, /class="fold sa num" id=\{`ow-\$\{g\(\)\.k\}-b`\}/);
  // What Show N more showed, and a group opened because it held the task, stay so when the list is drawn again.
  assert.match(oc, /const more = new Map<string, \{ all: boolean; limit: number \}>\(\)/);
  assert.match(oc, /more\.set\(key, \{ all: v, limit: limit\(\) \}\)/);
  assert.match(oc, /more\.set\(key, \{ all: all\(\), limit: next \}\)/);
  assert.equal((oc.match(/if \(holds && !folds\.has\(key\)\) folds\.set\(key, true\);/g) ?? []).length, 2);
});

test("Task 1 (P2-3, M6): each side scrolls on its own, and the task's side keeps its end gutter", () => {
  const oc = source("outcome/Outcome.tsx");
  assert.match(oc, /<Match when=\{opened\(\)\}>\s*<div class="main s10e tko">/);
  const css = source("design/r5a-work.css");
  assert.match(css, /\.app\.r27>\.main\.s10e\.tko\{display:flex;flex-direction:column;gap:12px;overflow:hidden;padding-bottom:0\}/);
  assert.match(css, /\.s10e\.tko>:not\(\.sp\)\{flex:none\}/, "the head, the offline bar and a form keep their height over tall panes");
  assert.match(css, /\.s10e\.tko>\.sp\{flex:1 1 0;min-height:0;grid-template-rows:minmax\(0,1fr\);align-items:stretch\}/);
  assert.match(css, /\.s10e\.tko>\.sp>\.pn\{min-height:0;overflow-y:auto;/);
  assert.match(css, /\.s10e\.tko>:is\(\.mh\.lh,\.sy-off\)\+\.sp\{margin-top:-12px\}/, "the panes run up to the rule over them");
  assert.match(css, /\.s10e\.tko>:is\(\.mh\.lh,\.sy-off\)\+\.sp>\.pn\{padding-top:12px;scroll-padding-top:12px\}/, "and keep the 12px inside their scrollers");
  assert.match(css, /\.s10e\.tko>\.sp>\.pn\.ls\{margin-inline-start:-8px;padding-inline-start:8px\}/, "the rows' 8px overhang stays inside the list's scroller");
  assert.match(css, /\.s10e\.tko>\.sp>\.pn\.it\{padding-inline-end:16px\}/, "Close task's -8px stays inside the pane");
  assert.match(css, /\.s10e \.tkbar\{[^}]*margin-inline-end:-8px/);
});

test("Task 1 (Direction A): the facts are a two-column ledger on every screen, the phone's old column undone", () => {
  const task = source("outcome/Task.tsx");
  assert.match(task, /<div class="tkfd"[ >]/, "one row of the ledger, the same on every screen");
  const ledger = source("design/outcome-ledger.css");
  assert.match(ledger, /\.s10e \.tkf>\.tkfd\{--vp:0px;grid-template-columns:120px minmax\(0,1fr\);column-gap:12px;align-items:start;min-height:40px;padding-block:4px\}/);
  assert.match(ledger, /html\[data-u-at="phone"\] \.s10e \.tkf>\.tkfd\{grid-template-columns:84px minmax\(0,1fr\);/);
  assert.match(ledger, /html\[data-u-at="phone"\] \.s10e \.tkf>\.tkfd>dd\{grid-column:2;min-height:0\}/);
  // The kit puts every dd in column 2 (unified.css), as the ledger does; the phone's older single-column rules in
  // r5a-work.css load before the ledger, which wins over them.
  assert.match(source("design/unified.css"), /\.u-facts dd \{\s*grid-column: 2;/);
});

test("Task 1 (P2-1, M5, M7): the chips pack at the start; the forms and the fold keep their spacing; sections are h3", () => {
  const css = source("design/r5a-work.css");
  assert.match(css, /\.s10e \.tkd>\.tkc\{[^}]*justify-content:flex-start/, "the shipped .stl's space-between is undone");
  assert.match(css, /\.s10e \.tkd>:is\(\.acts,\.nf\)\{margin-top:20px\}/, "Done, Drop and Reopen sit 20px under the section above");
  assert.match(css, /\.s10e \.u-fold\.tkci\{margin-top:8px\}/, "20px under the last group, the column's 12px gap counted");
  assert.match(css, /html\[data-u-at="phone"\] \.s10e \.u-fold\.tkci\{margin-top:0\}/, "12px on the phone: the gap alone");
  const task = source("outcome/Task.tsx");
  assert.equal((task.match(/<h3 id="tkwo-h">\{heading\(\)\}<\/h3>/g) ?? []).length, 2);
  assert.doesNotMatch(task, /<h2 id="tkwo-h">/);
});

test("Task 1 (P2-4, M3): Nobody yet only when no thread has it; a closed task is worked on by the thread that finished it", () => {
  const task = source("outcome/Task.tsx");
  const w = task.slice(task.indexOf("function Working("), task.indexOf("/** Where a task no thread has claimed yet"));
  // The row is drawn for a claim whose thread is not on the device yet: "Agent" until it is.
  assert.match(w, /<Show\s+when=\{id\(\)\}\s+fallback=/);
  assert.doesNotMatch(w, /id\(\) && thread\(\)/);
  assert.match(w, /\|\| \(ended\(\) \? pastRole\(ended\(\)!, cap\) : "Agent"\)/);
  assert.match(w, /<Show when=\{!props\.closed && thread\(\)\}>\s*<ExecWhere thread=\{thread\(\)\} item=\{props\.i\} whole=\{whole\(\)\}>/);
  // Residual M1: a worker's row still held cut reads as not in yet, never its role's or project's place first.
  assert.match(w, /const whole = useWholeThread\(\(\) => \(props\.closed \? null : str\(claim\(\)\?\.thread\) \|\| null\)\);/);
  // Closed: the hub clears the claim, so the newest finished past thread, and the time it ended.
  assert.match(w, /pastClaimsOf\(props\.i\)\.find\(\(c\) => c\.ended_how === "finished"\)/);
  assert.match(w, /props\.closed \? \(ended\(\)\?\.ended_at \?\? null\)/);
  assert.match(w, /props\.closed \? `ended \$\{a\}` : `started \$\{a\}`/);
  // Run as the panel runs it: newest first, so the thread that finished it is the newest finished one.
  const c = pastClaimsOf({ past_claims: [claim("thr_old", "finished", 100), claim("thr_gave", "handed_back", 300), claim("thr_new", "finished", 200)] });
  assert.equal(c.find((x) => x.ended_how === "finished")?.thread, "thr_new");
});

test("Task 4 (M1, M2) and Task 1 (P2-6): the count's spacing, the chip's height, and Round N at a row's end", () => {
  const oc = source("outcome/Outcome.tsx");
  // The words and their comma only when the second line says something first; one space, from the stylesheet.
  assert.match(oc, /<Show when=\{says\(\)\}>\s*<span class="tkcut">\{words\}\{factGap\(\)\.trimEnd\(\)\}<\/span>\s*<\/Show>\s*<span class="tkkeep">\{pastWords\(past\(\)\)\}<\/span>/);
  const css = source("design/r5a-work.css");
  assert.match(css, /\.s10e \.tkcut\+\.tkkeep::before\{content:" "\}/);
  assert.doesNotMatch(css, /\.tkcut\+\.tkkeep\{margin/);
  assert.match(css, /\.tkl1>\.tkpc\{flex:none;margin-block:-2px\}/, "the chip keeps the title's line 20px");
  // Round N: under a pointer, open, from the second round on (the hub counts from 0), over what waits behind it.
  assert.match(oc, /const round = \(\) => \(!phone\(\) && !closed\(\) \? Number\(props\.i\.round \?\? 0\) : 0\)/);
  assert.match(oc, /<Show when=\{round\(\) > 0\}>\s*<span>\{roundWords\(round\(\)\)\}<\/span>/);
  assert.equal(past.roundWords(1), "Round 2");
  assert.match(css, /\.s10e \.ar\.ot>\.bn\.tkb\{display:grid;justify-items:end/);
});

test("Task 5 (M4): on the phone the fold's line is a 44px row, its words first and its chevron last", () => {
  const css = source("design/r5a-work.css");
  assert.match(css, /html\[data-u-at="phone"\] \.s10e \.u-fold\.tkci>\.u-fold-t\{justify-content:space-between;min-height:44px;color:var\(--u-text,var\(--text\)\)\}/);
  assert.match(css, /html\[data-u-at="phone"\] \.s10e \.u-fold\.tkci>\.u-fold-t>\.u-ic\{order:1;width:16px;height:16px;color:var\(--u-text-2\)\}/);
});

test("Task 1 (R15): the Outcome's More menu has no Add part, and nothing opens a New part form", () => {
  const oc = source("outcome/Outcome.tsx");
  assert.doesNotMatch(oc, /Add part|New part|outcome\.create|value="part"/);
  const menu = oc.slice(oc.indexOf("const outcomeMenu"), oc.indexOf("const inlineForm"));
  const items = [...menu.matchAll(/<MenuItem class="mi( sep)?" value=[^>]*>\s*([^<]+?)\s*<\/MenuItem>/g)].map((m) => (m[1] ? `-${m[2]}` : m[2]));
  assert.deepEqual(items, ['Rename', 'Copy outcome ID', '{parked() ? "Resume" : "Move to Later"}', "-Close"]);
  assert.match(oc, /send(?:Said)?\("outcome\.rename"/, "the rename form stays");
});

test("Task 1: the eight shipped things stay", () => {
  const oc = source("outcome/Outcome.tsx");
  // (1) the counts line, (2) what it is part of, in its trail, (3) the find field, (4) the parts filter, (5) the groups and their defaults,
  // (6) the fallback words, (7) both grips, (8) what a row carries.
  for (const kept of [
    // Direction A: the counts line is the lane strip, Active, Queued, Waiting and Closed, each a filter; it stays while
    // the hub still holds tasks past the pages read (Wave S3b's openCount()).
    'aria-label="Task lanes"',
    '{ k: "moving", name: "In progress", n: tally().moving }',
    '{ k: "closed", name: "Closed", n: closed().length }',
    "openCount() === 0",
    // A project's "Other" (its tasks in no outcome) names itself; an outcome's find is as it was.
    'aria-label={isOther() ? "Find in Other" : "Find in outcome"}',
    "aria-label={`Part: ${partLabel()}`}",
    "All parts",
    "Not in a part",
    "Open part",
    'name="In progress" items={by().moving} s="moving" open ',
    'name="Queued" items={by().next} s="next" open={false}',
    'name="Waiting" items={waiting()} s="waiting" open={by().stuck.length > 0 || by().you.length > 0}',
    'name="Closed" items={shownClosed()} s="next" open={false}',
    "CLOSED_STEP",
    '"No matching tasks" : "Nothing open"',
    " behind`}</span>",
    "<ItemExecWhere item={props.i} compact />",
    "class=\"ptg\"",
    "class=\"trepo\"",
    'kind="task" class="ib cpr"',
    "dragProps(",
    "folds.get(key)",
  ])
    assert.ok(oc.includes(kept), kept);
  for (const [k, name] of [["stuck", "Stuck"], ["you", "On you"], ["item", "On another task"], ["project", "On another project"], ["capacity", "On a free place"], ["time", "On a date"], ["outside", "On something outside"], ["hold", "On hold"]])
    {
    assert.ok(oc.includes(`["${k}", "outcomes.wait.${k}"]`), name);
    assert.equal(englishWords().get(`outcomes.wait.${k}`), name);
  }
  // Ruling 15: "Show N more", N being what the press adds.
  assert.match(oc, /<ScreenTrail shape="stacked" \/>/);
  assert.match(oc, /`Show \$\{props\.items\.length - SHOWN\} more`/);
  assert.match(oc, /`Show \$\{Math\.min\(props\.step!, left\(\)\)\} more`/);
});

// ------------------------------------------------------------------ Task 5: check-ins

test("Task 5: the state words are Running, Queued, Settled, Failed, Idle", () => {
  assert.deepEqual(["running", "queued", "done", "failed", "waiting"].map(hive.workerSaid), ["Running", "Queued", "Settled", "Failed", "Idle"]);
});

test("Task 5: with 0, 1, 5 and 8 check-ins: no fold; 1 check-in; five rows and no Show more; five rows and Show 3 more", () => {
  const w = (id, rev, extra = {}) => ({ id, project: "prj_a", created_rev: rev, origin: { kind: "hub", hidden: true, scope: { kind: "outcome", outcome: "out_a" } }, ...extra });
  const fold = (n) => {
    const rows = Array.from({ length: n }, (_, i) => w(`thr_${i}`, i));
    if (!rows.length) return "no fold";
    const cut = say.folded(rows.length, false, 5);
    return `${hive.checkInsSummary(rows.length, hive.runningCount(rows))}; ${cut.shown} rows${cut.hidden ? `; ${say.showMore(cut.hidden)}` : ""}`;
  };
  assert.deepEqual([0, 1, 5, 8].map(fold), ["no fold", "1 check-in; 1 rows", "5 check-ins; 5 rows", "8 check-ins; 5 rows; Show 3 more"]);
  // ", 1 running" only while one runs: what is queued or idle is not counted.
  const rows = [w("thr_r", 3, { state: "running" }), w("thr_q", 2, { state: "queued" }), w("thr_i", 1)];
  assert.equal(hive.checkInsSummary(rows.length, hive.runningCount(rows)), "3 check-ins, 1 running");
  assert.equal(hive.checkInsSummary(4, 0), "4 check-ins");
});

test("Task 5: what a check-in was for, in words", () => {
  const w = (scope) => ({ id: "thr", project: "prj_a", origin: { kind: "hub", hidden: true, scope } });
  assert.equal(hive.checkInFor(w({ kind: "outcome", outcome: "out_a" }), "out_a"), "For this outcome");
  assert.equal(hive.checkInFor(w({ kind: "outcome", outcome: "out_part" }), "out_a"), "For a part");
  assert.equal(hive.checkInFor(w({ kind: "item", item: "itm_1" }), "out_a"), "For a task");
});

test("Task 5: the fold replaces the page's last Hive activity, closed at first, and leads to Agent discussions", () => {
  const oc = source("outcome/Outcome.tsx");
  assert.match(oc, /<CheckIns project=\{p\(\)\} outcome=\{props\.id\} rows=\{hiveWorkers\(\)\} held=\{projectWorkers\.held\(\)\} open=\{checksOpen\(\)\} onOpenChange=\{setChecksOpen\} \/>/);
  assert.match(oc, /folds\.get\(checksKey\(\)\) \?\? false/, "closed when the page first opens");
  assert.ok(oc.indexOf("<CheckIns ") > oc.indexOf('id="og-closed"'), "after Closed, at the foot of the list");
  const ci = source("outcome/CheckIns.tsx");
  assert.match(ci, /<Show when=\{props\.rows\.length > 0\}>/, "no fold when there are none");
  assert.match(ci, /go\(\{ project: props\.project, screen: \{ kind: "agent-discussions" \} \}\)/);
  assert.match(ci, /All Agent Activity/);
  assert.match(ci, /label=\{`\$\{title\(\)\}\. \$\{second\(\)\}\. \$\{word\(\)\}\. Open this check-in`\}/);
  assert.match(ci, /go\(\{ project: props\.project, screen: \{ kind: "thread", id: str\(props\.row\.id\) \} \}\)/, "a row opens the thread; the sidebar does not change");
  assert.match(ci, /workerStatus\(props\.row\) === "failed" \? "tkw tkbad" : "tkw"/, "only Failed takes the fault colour");
});

test("Task 5: a search of the client finds no HiveActivity and no hva class", () => {
  assert.equal(existsSync(resolve(SRC, "thread/HiveActivity.tsx")), false);
  const hits = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(tsx?|css|mjs|json)$/.test(name) && /HiveActivity|\bhva\b|\bhva-|\.hva/.test(readFileSync(path, "utf8"))) hits.push(path);
    }
  };
  // The app's own code and stylesheets (the tests that say the old section is gone name it, so they are not read).
  walk(SRC);
  assert.deepEqual(hits, []);
  // The stylesheet is gone with the Stage 3 merge, and nothing imports it.
  assert.equal(existsSync(resolve(SRC, "design/hive-activity.css")), false);
});
