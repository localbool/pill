// Post-Stage-3 glossary sweep (owner glossary of 13 Dec: Deliverable, Wiki doc, Inbox, Task, Place / Machine,
// Expanded). The swept files say none of the retired words a member reads: a node is a Machine, a page an agent made is a
// Deliverable, a wiki page a Wiki doc, Full view is Expanded, a project's "Needs you" count is Inbox, an Item a Task.
// What stays on purpose: a PDF's own page numbers ("Page 3"), the hub's literal messages the system-message matchers read,
// and "node" among Places' invisible search words (searching "node" still finds Add machine).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AS_MARKUP, asEnglish } from "./i18n-english.mjs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const source = (rel) => asEnglish(readFileSync(resolve(SRC, rel), "utf8"), {}, AS_MARKUP);

/** A file's source without its comments, so a comment's history ("// ---- Add node") is never taken for a word on screen. */
const code = (rel) =>
  source(rel)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");

/** Each swept file and the retired words it must no longer say. */
const RETIRED = {
  "settings/Places.tsx": [
    '"Nodes"',
    ">Nodes<",
    '"Add node"',
    "Add node\n",
    "No nodes yet",
    "Node on this machine",
    "No node on this machine",
    "Enable node on this machine",
    "Resume node",
    "Pause node\n",
    '"Hub + node"',
    '"Hub and node"',
    '"hub + node"',
    '"Hub + new node"',
    "A new node runs threads",
    "Existing node",
    "Its node keeps running",
    "Its node stays",
    "No local node",
    "`Node on ${props.host}`",
    "Node on {props.host}",
    "And the node on",
    "Keep running as a node",
    'title="Pause node"',
    'title="Turn off node"',
    "Turn it back on from Nodes",
    "Node to host the hub",
    "The old machine's node",
    "Threads run on your other nodes",
    "The node stays on it",
    "restart the node there",
    "every other node",
    "the node on this machine",
    "Node, on the hub's machine",
    "a node runs threads and their commands",
    '|| "a node"',
    '|| "Node")',
    'node: "Node" }',
    '<LRow name="Node" end',
    "No runner",
    "No local runner",
    "Turn off node",
    "from Nodes.",
    'away: "Machine" }',
  ],
  "settings/Sandboxes.tsx": ['"Nodes"'],
  "settings/findSettings.ts": ['"Nodes"'],
  "fleet/words.ts": ["Too many nodes failed"],
  "asks/PageReview.tsx": ['"A page"', "Full view", "whole page", "Expanded\n"],
  "asks/AskAttached.tsx": ['"A page"'],
  "asks/ReviewBlocks.tsx": ["Full view", "This page can't be shown here.", "This deliverable can't be shown here.", '"Expanded"'],
  "asks/Questions.tsx": ["Is this page right?"],
  "asks/native.ts": ['"Pin page"', '"Unpin page"', 'return "Item"'],
  "asks/pageCache.ts": ["This page is no longer there.", "version of the page", "The page could not be read."],
  "asks/pageNotes.ts": ['"Whole page"', "This page has too many", "Ask for a new page.", "This page's project"],
  "attach/EntityHover.tsx": ['"Needs you"', '"Wiki page"'],
  "attach/entityMeta.ts": ['page: "Page"', '"Needs you"'],
  "outcome/Task.tsx": ['"Needs you"'],
  "agents/agents.ts": ['"Needs you"'],
  "attach/Chips.tsx": ['"A page"', '"A wiki page"'],
  "attach/entities.ts": ['|| "Page"'],
  "review/Review.tsx": ['"Whole page"', "whole page"],
  "runs/words.ts": ["a wiki page is written", "A wiki page was written"],
  "settings/memoryWords.ts": ['"Wiki page"'],
  "shell/Sidebar.tsx": [", needs you`", '<span class="sr">, needs you</span>', "need you in Personal & Home"],
};

test("the swept files say none of the retired glossary words", () => {
  for (const [file, words] of Object.entries(RETIRED)) {
    const s = code(file);
    for (const w of words) assert.ok(!s.includes(w), `${file} still says ${JSON.stringify(w)}`);
  }
});

test("the new words are where the old ones were", () => {
  const places = code("settings/Places.tsx");
  for (const w of [
    '<h2 id="nds-h">Machines</h2>',
    'add: "Add machine"',
    '"No machines yet"',
    '<LSection name="Hub machine" id="hub-m">',
    '<LSection name="Threads on this machine" id="hub-n">',
    'name="Not running threads"',
    "Run threads here\n",
    'skip ? "Local threads" :',
    'away: "Another machine" }',
    "Turn it on again from Places.",
    "Turning it off pauses threads on this machine and every other machine",
    "Turn off machine\n",
    '"Hub + machine"',
    '"Hub and machine"',
    'title="Existing machine"',
    'title="Turn off machine" sub="Running threads stop. Turn it back on from Places."',
    "Run this on a macOS or Linux machine to connect it to the hub.",
  ])
    assert.ok(places.includes(w), w);
  assert.ok(code("settings/Sandboxes.tsx").includes('<LSection name="Machines">'));
  assert.match(code("settings/findSettings.ts"), /Places: \["Hub", "Machines",/);
  // Expand is the action beside Add notes: an action's verb, Full view retired.
  assert.match(code("asks/PageReview.tsx"), /^\s+Expand$/m);
  assert.ok(code("asks/ReviewBlocks.tsx").includes('{sinkOf(props.at) ? "Add notes" : "Expand"}'));
  assert.ok(code("asks/ReviewBlocks.tsx").includes(`setWhy("This view can't be shown here.")`));
  assert.match(code("asks/PageReview.tsx"), /Note on the whole deliverable/);
  // The note toggle is a secondary control (never the primary beside Approve), and says what it ends: Finish notes.
  assert.ok(code("asks/PageReview.tsx").includes('{noting() ? "Finish notes" : "Add notes"}'));
  assert.doesNotMatch(code("asks/PageReview.tsx"), /pri: noting\(\)/);
  assert.ok(code("asks/AskAttached.tsx").includes('{str(page()?.title) || "Deliverable"}'));
  const hover = code("attach/EntityHover.tsx");
  for (const w of ['{ label: OPEN_WORK[2], value: n(x.asks_open) }', '["thread.entity.card.openOutcomes", "thread.entity.card.running", "thread.entity.card.inbox"]', 'cell.label === OPEN_WORK[2] && cell.value > 0'])
    assert.ok(hover.includes(w), `the project card's Inbox: ${w}`);
  assert.ok(hover.includes('|| "Wiki doc"'));
  assert.ok(code("attach/entityMeta.ts").includes('page: "Deliverable"'));
  const thread = code("i18n/catalogs/en/thread.ts") + code("i18n/catalogs/en/threadBoot.ts");
  for (const w of ['"entity.card.inbox": "Inbox"', '"entity.card.openOutcomes": "Open outcomes"', '"entity.card.running": "Running"', '"entity.wikiDoc": "Wiki doc"', '"entity.kind.deliverable": "Deliverable"']) assert.ok(thread.includes(w), w);
  assert.ok(code("asks/native.ts").includes('return "Task";'));
  // A screen reader hears what the mark shows (its title is "Needs your answer"), on the project row and a thread's mark.
  const side = code("shell/Sidebar.tsx");
  assert.ok(side.includes("`${str(p().name)}, needs your answer`") && side.includes('<span class="sr">, needs your answer</span>'));
  // No count beside search in the header (#45478): Personal & Home's asks are the Inbox's to count.
  assert.ok(!side.includes("waiting for your answer in Personal & Home"), "the header's count is gone");
  const header = side.slice(side.indexOf("export function Header()"), side.indexOf("\n}\n", side.indexOf("export function Header()")));
  assert.ok(header.includes('<header class="sh"') && !header.includes('class="np') && !header.includes("useInbox"), "Header() draws no count");
});

test("what stays: a PDF's page numbers, the hub's literal messages, and node as a search word", async () => {
  // A PDF's pages are pages: the PDF viewer's page field and a note's place on one.
  assert.ok(code("deliverables/adapters/PdfAdapter.tsx").includes('<span class="dla-vh">Page</span>'), "the PDF viewer's page label");
  assert.ok(code("deliverables/noteSinkBridge.ts").includes("page: Math.max(0, Math.floor(sel.page_index)) + 1"), "a note on a PDF's page, counted from 1");
  assert.ok(code("asks/pageNotes.ts").includes("`Page ${a.page}`"));
  const N = await load("asks/pageNotes", { "../sync": "const send = () => ({ answer: Promise.resolve({ ok: true }) });", "./pageCache": "const isPendingNote = () => false, optimisticAddNote = () => \"pending-note-1\", optimisticDismissNote = () => {}, reconcilePageNote = () => {}, rollbackPageNote = () => {};" });
  assert.equal(N.placeWords({ anchor: { on: "pdf", name: "Plan.pdf", page: 3 }, kind: "text" }), "Page 3");
  assert.equal(N.placeWords({ anchor: null, kind: "text" }), "Whole deliverable");
  // The system-message matchers read the hub's own words, which still say "wiki page": each of the six, as written.
  const sys = source("thread/systemMessage.ts");
  for (const w of [
    '["Your change to the pinned wiki page ", "Wiki change was not applied"]',
    '["Your request about the wiki page ", "Wiki change was not applied"]',
    '["Your move of the wiki pages ", "Wiki move was not applied"]',
    '["Your change to the pinned wiki page ", /^Your change to the pinned wiki page "[^\\n]*" was not made:/]',
    '["Your request about the wiki page ", /^Your request about the wiki page "[^\\n]*" was not carried out:/]',
    '["Your move of the wiki pages ", /^Your move of the wiki pages at "[^\\n]*" to "[^\\n]*" was not made:/]',
  ])
    assert.ok(sys.includes(w), `systemMessage.ts keeps ${w}`);
  // Searching "node" still finds Add machine.
  assert.match(code("settings/Places.tsx"), /\{ words: "node machine join token install", name: "Add machine", path: \["add"\] \}/);
});

test("words modules: a rollout's reason and a routine's wiki event", () => {
  assert.match(source("fleet/words.ts"), /too_many_failed: "Too many machines failed"/);
  assert.match(source("runs/words.ts"), /"page\.written": \["jobs\.runs\.event\.docWritten", "jobs\.runs\.past\.docWritten"\]/);
  const jobs = source("i18n/catalogs/en/jobs.ts");
  assert.match(jobs, /"runs\.event\.docWritten": "a wiki doc is written"/);
  assert.match(jobs, /"runs\.past\.docWritten": "A wiki doc was written"/);
});
