// Unified UX Stage 3, wave U1-B1: Search (UNIFIED_SPEC 7.1, Search; section 9, S7 and S9's Search part) and the way
// Search's "Go to" opens Settings (Settings 1). Read from the files themselves, with no page and no hub: the pure rules
// of `search/order.ts` are run, and `search/Search.tsx` is read for its wiring.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { asEnglish } from "./i18n-english.mjs";
import { load } from "./ts.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const read = (rel) => readFileSync(resolve(SRC, rel), "utf8");
const search = asEnglish(read("search/Search.tsx"));
const css = read("search/search.css");

// `order.ts` reads the sidebar's rules (`thread/messageable`): compiled with its relative imports.
const order = await load("search/order", { "@pill/sync": 'import { THREADS_PAGE_QUERY_MAX } from "../../../sync/src/frames";' });
const { LISTED_BY, listedThread } = await load("thread/messageable");
const { lastTurnAt } = await load("shell/threadOrder");
const { SLIM_THREAD, cut } = await load("../../sync/src/frames");

// ---- the four categories, their order and its moves --------------------------------------------------------------

test("the kinds are All, Discussions, Threads, Tasks and Outcomes, one at a time", () => {
  assert.deepEqual(
    order.KINDS.map((k) => k.name),
    ["All", "Discussions", "Threads", "Tasks", "Outcomes"],
  );
  assert.match(search, /role="radiogroup" aria-label="Kinds"/);
  assert.match(search, /role="radio"[^>]*aria-checked=/);
});

test("a move takes one place up or down and nothing past either end; a drop lands where it is put", () => {
  const def = ["discussions", "threads", "tasks", "outcomes"];
  assert.deepEqual(order.moveCategory(def, "threads", -1), ["threads", "discussions", "tasks", "outcomes"]);
  assert.deepEqual(order.moveCategory(def, "threads", 1), ["discussions", "tasks", "threads", "outcomes"]);
  assert.equal(order.moveCategory(def, "discussions", -1), null);
  assert.equal(order.moveCategory(def, "outcomes", 1), null);
  assert.equal(order.moveCategory(def, "nope", 1), null);
  assert.deepEqual(order.dropCategory(def, "outcomes", 0), ["outcomes", "discussions", "threads", "tasks"]);
  assert.deepEqual(order.dropCategory(def, "discussions", 9), ["threads", "tasks", "outcomes", "discussions"]);
});

test("a move is said in the app's own form", () => {
  assert.equal(order.movedWords("Threads", 1, 4), "Threads moved to 1 of 4");
  assert.match(search, /announce\(movedWords\(CATEGORY_NAMES\[cat\], order\.indexOf\(cat\) \+ 1, order\.length\)\)/);
});

test("six hits while every kind shows; 20, then 20 more a press, for a kind alone", () => {
  assert.equal(order.shownOf("all", 0), 6);
  assert.equal(order.shownOf("all", 3), 6);
  assert.equal(order.shownOf("tasks", 0), 20);
  assert.equal(order.shownOf("tasks", 2), 60);
  assert.match(search, /alone\(\) \? "Show more" : "Show all"/);
  assert.match(search, /kind\(\) === "all" \? setKind\(g\.cat\) : setMore\(\(n\) => n \+ 1\)/, "Show all chooses the kind; Show more lists more");
});

test("the order and the folds are the member's, read from their row and saved for every device with member.set_ui_prefs", () => {
  assert.match(search, /resolveMemberUiPrefs\(me\(\) \?\? null\)/);
  assert.match(search, /useRow\("member", \(\) => status\(\)\?\.member \?\? null\)/);
  assert.match(search, /setMemberUiPrefs\(patch\)/);
  assert.match(search, /send\(\{ search_order: next \}\)/);
  assert.match(search, /send\(\{ search_collapsed: \{ \[c\]: on \} \}\)/);
  assert.doesNotMatch(search, /localStorage/, "never kept in the browser's own store");
});

test("each category's head folds in one press and has a grip named Move {name}; a kind alone has neither", () => {
  assert.match(search, /aria-expanded=\{isFolded\(\) \? "false" : "true"\}/);
  assert.match(search, /aria-label=\{`Move \$\{name\(\)\}`\}/);
  assert.match(search, /<Show when=\{!alone\(\)\}>\s*<button[\s\S]*?class="scg-g"/);
  // The grip lifts at once; a mouse lifts by the head past 4px; Up and Down move one place; Escape puts it back.
  assert.match(search, /onPointerDown=\{\(e: PointerEvent\) => lift\(g\(\)\.cat, e, true\)\}/);
  assert.match(search, /e\.pointerType === "mouse" && lift\(g\(\)\.cat, e, false\)/);
  assert.equal(order.LIFT_PX, 4);
  assert.match(search, /e\.key === "ArrowUp" \|\| e\.key === "ArrowDown"/);
  assert.match(search, /ev\.key === "Escape" && up && [^\n]*stop\(false\)/);
  // The phone's grip is a 44px target.
  assert.match(css, /\.srp \.scg-g\{width:44px;height:44px/);
});

// ---- thread text ------------------------------------------------------------------------------------------------

test("thread text is off at the start of every search and never saved", () => {
  assert.match(search, /createEffect\(open, \(o\) => \{\s*if \(!o\) return;\s*setTextOn\(false\)/);
  assert.match(search, /\(\) => query\(\)\.trim\(\) === "",\s*\(empty\) => \{\s*if \(empty\) setTextOn\(false\)/);
  assert.doesNotMatch(search, /text_on|search_text|textOn[^\n]*setMemberUiPrefs/);
});

test("thread text asks threads.search for Discussions and Threads, says it is searching, and says a failure with Try again", () => {
  assert.match(search, /the\(\)\.searchThreads\(\{ query: cutQuery\(a\.q\), project: textProjectOf\(a\.choice\), kind: k \}\)/);
  assert.match(search, /\(\["discussions", "threads"\] as const\)/);
  assert.match(search, /<Spin label="Searching thread text" \/>/);
  assert.match(search, /Couldn't search thread text\./);
  assert.match(search, /Try again/);
  // Only the newest question's answer is kept.
  assert.match(search, /ask === asked && setGot/);
});

test("a thread found by its title and by its text shows once; text hits come after, newest first", () => {
  const text = [
    { thread_id: "a", at: 1 },
    { thread_id: "b", at: 5 },
    { thread_id: "c", at: 3 },
    { thread_id: "b", at: 2 },
  ];
  assert.deepEqual(
    order.textHitsAfter(["a"], text).map((h) => h.thread_id),
    ["b", "c"],
  );
  assert.match(search, /\[\.\.\.titled\.map\(\(h\) => h\.id\), \.\.\.seen\],\s*t\.hits/);
  // Across both groups too: a thread the hub files under the other kind never shows twice (Review 1 minor).
  assert.match(search, /const d = withText\("discussions", disc, rest\.map\(\(h\) => h\.id\)\);/);
  assert.match(search, /const r = withText\("threads", rest, \[\.\.\.disc\.map\(\(h\) => h\.id\), \.\.\.d\.hits\.map\(\(h\) => h\.id\)\]\);/);
  assert.match(search, /hits: \[\.\.\.titled, \.\.\.more\]/);
});

test("a snippet's found words are marked", () => {
  assert.deepEqual(order.snippetParts("the [plan] for [Q3]."), [
    { text: "the ", mark: false },
    { text: "plan", mark: true },
    { text: " for ", mark: false },
    { text: "Q3", mark: true },
    { text: ".", mark: false },
  ]);
});

// ---- outcomes of every state (S9) -------------------------------------------------------------------------------

test("outcomes of every state are listed: open first, then later, then settled, the last two saying so", () => {
  const rows = [{ id: 1, state: "done" }, { id: 2, state: "later" }, { id: 3, state: "open" }, { id: 4, state: "open" }];
  assert.deepEqual(
    order.sortOutcomes(rows).map((r) => r.id),
    [3, 4, 2, 1],
  );
  assert.equal(order.outcomeStateWord("open"), undefined);
  assert.equal(order.outcomeStateWord("later"), "Later");
  assert.equal(order.outcomeStateWord("done"), "Settled");
  assert.match(search, /useRows(?:Loaded)?\("outcome", \(\) => \(\{ kind: "outcome" \}\)\)/, "every state is read, no where on the state");
  assert.doesNotMatch(search, /hideSettled|hide_settled/, "the hide-settled switches never hide anything in Search");
});

// ---- the project choice, the filter row and the states -----------------------------------------------------------

test("the project choice reads All projects at first, lists Home and each project, and has its own field past eight", () => {
  assert.equal(order.PROJECTS_FIELD_PAST, 8);
  assert.match(search, /\{ c: \{ kind: "all" \}, name: "All projects" \}, \{ c: \{ kind: "home" \}, name: "Home" \}/);
  assert.match(search, /aria-label="Search projects"/);
  assert.match(search, /setChoice\(\{ kind: "all" \}\)/);
  // Escape closes the project list first; the box stays.
  assert.match(search, /if \(e\.key === "Escape"\) return void \(e\.preventDefault\(\), e\.stopPropagation\(\), close\(\)\)/);
  assert.equal(order.inChoice({ kind: "home" }, null), true);
  assert.equal(order.inChoice({ kind: "home" }, "p1"), false);
  assert.equal(order.inChoice({ kind: "project", id: "p1" }, "p1"), true);
  assert.equal(order.textProjectOf({ kind: "home" }), null);
  assert.equal(order.textProjectOf({ kind: "project", id: "p1" }), "p1");
});

test("with no hit: Nothing found, Search thread text while off (desktop only), Search all projects while one is chosen", () => {
  assert.match(search, /<span>Nothing found<\/span>/);
  assert.match(search, /!textOn\(\) && !phone\(\)/);
  assert.match(search, /Search all projects/);
});

test("the switch ends the filter row on the desktop and is a row of its own once there are words on the phone", () => {
  assert.match(search, /<Show when=\{!phone\(\)\}>\s*<Toggle class="stx" label="Search thread text"/);
  assert.match(search, /<Show when=\{phone\(\) && query\(\)\.trim\(\)\}>\s*<Toggle class="stx stx-row" label="Search thread text"/);
  // The phone's own toggle padding (`html[data-u-at="phone"] .u-toggle`, 0,2,1) would take the inset away: outranked.
  assert.match(css, /\.srp \.u-toggle\.stx-row\{padding:4px var\(--phx,16px\);min-height:44px\}/);
});

test("the desktop box is 640 wide, 12% of the window down, and only the hits scroll", () => {
  // No taller than what the keys leave (`--app-h`, #22178), 24px clear of its foot as before.
  assert.match(css, /\.bd \.app>\.srw \.pal\{top:12vh;max-height:calc\(var\(--app-h,100vh\) - 12vh - 24px\)/);
  assert.match(css, /\.pal>\.pcm>\.res\{flex:1 1 auto;min-height:0;overflow-y:auto/);
});

// ---- Discussions and Threads: the sidebar's rules (`listedThread`) and the hub's (`threads.search`) -----------------

const ROLES = { hive: new Set(["rol_hive"]), workspace: new Set(["rol_ws"]) };
// Roles left out: read. `undefined` passed: still being read.
const disc = (picked, ...rest) => order.isSearchDiscussion(picked, rest.length ? rest[0] : ROLES, picked.id ?? "thr_x");
const P = "prj_a";

test("1. a member-opened Hive discussion, unpinned and idle (no turn_by: slim_thread drops it at rest), is a discussion", () => {
  assert.equal(disc({ project: P, role: "rol_hive", "origin.kind": "member" }), true);
  assert.equal(disc({ project: P, role: "rol_hive" }), true, "from before origins were kept");
  assert.equal(disc({ project: P, role: "rol_hive", "origin.kind": "member", pinned: false }), true, "unpinned");
  assert.equal(disc({ project: P, role: "rol_hive", "origin.kind": "member" }, undefined), true, "while the roles are still read");
});

test("2. a member-opened Hive discussion whose last turn was a board watch's, a wake's or a peer's is a discussion still", () => {
  for (const by of ["thread", "hub", "board", "wake", "routine"]) {
    assert.equal(disc({ project: P, role: "rol_hive", "origin.kind": "member", "turn_by.kind": by }), true, `turn_by ${by}`);
  }
});

test("3. a project thread with no role yet: the member's is a discussion, an agent's or the hub's is not until taken", () => {
  assert.equal(disc({ project: P, "origin.kind": "member" }), true);
  assert.equal(disc({ project: P }), true, "no origin at all");
  assert.equal(disc({ project: P, "origin.kind": "thread" }), false);
  assert.equal(disc({ project: P, "origin.kind": "hub", pinned: true }), true, "pinned");
});

test("4. a member's thread moved into a project in a workspace role is a discussion while it holds no outcome", () => {
  assert.equal(disc({ project: P, role: "rol_ws", "origin.kind": "member", outcomes: [] }), true);
  assert.equal(disc({ project: P, role: "rol_ws", "origin.kind": "member" }), true, "outcomes left out (slim: empty is unset)");
  assert.equal(disc({ project: P, role: "rol_ws", "origin.kind": "member", outcomes: ["out_1"] }), false, "with an outcome it is a task");
  assert.equal(disc({ project: P, role: "rol_ws", "origin.kind": "thread", outcomes: [] }), false, "an agent's in the same role is a task");
});

test("5. an agent's or the hub's Hive discussion is a thread until pinned or written in", () => {
  for (const kind of ["thread", "hub"]) {
    const row = { project: P, role: "rol_hive", "origin.kind": kind };
    assert.equal(disc(row), false, `${kind}: unpinned, nobody wrote in it`);
    assert.equal(disc({ ...row, "turn_by.kind": "thread" }), false, `${kind}: an agent took its last turn`);
    assert.equal(disc({ ...row, pinned: true }), true, `${kind}: pinned`);
    assert.equal(disc({ ...row, "turn_by.kind": "member" }), true, `${kind}: the member took its last turn`);
    assert.equal(disc({ ...row, joined_at: 1_000 }), true, `${kind}: the hub says a person wrote in it`);
    assert.equal(disc({ ...row, pinned: true }, undefined), false, `${kind}: never before the roles are read`);
  }
});

test("6. a non-Hive project role's thread (workhorse, reviewer) is a thread, pinned or written in", () => {
  for (const kind of ["member", "thread", "hub"]) {
    const row = { project: P, role: "rol_work", "origin.kind": kind };
    assert.equal(disc(row), false, kind);
    assert.equal(disc({ ...row, pinned: true }), false, `${kind}: pinned`);
    assert.equal(disc({ ...row, "turn_by.kind": "member", joined_at: 1 }), false, `${kind}: written in`);
  }
});

test("7. a helper is a thread, pinned or written in", () => {
  assert.equal(disc({ project: P, role: "rol_hive", "origin.kind": "member", "parent.as": "helper" }), false);
  assert.equal(disc({ project: P, role: "rol_hive", "origin.kind": "thread", "parent.as": "helper", pinned: true, "turn_by.kind": "member" }), false);
  assert.equal(disc({ project: P, role: "rol_hive", "origin.kind": "member", "parent.as": "handoff" }), true, "a handoff carries its parent's conversation on");
});

test("8. a routine's run is a thread, pinned or written in", () => {
  assert.equal(disc({ project: P, role: "rol_hive", "origin.kind": "routine" }), false);
  assert.equal(disc({ project: P, role: "rol_hive", "origin.kind": "routine", "origin.listed": true, pinned: true, "turn_by.kind": "member" }), false);
});

test("9. a Home thread is a thread, the Assistant's too; a hidden check-in is neither", () => {
  assert.equal(disc({ project: null, "origin.kind": "member" }), false);
  assert.equal(disc({ "origin.kind": "member", pinned: true, "turn_by.kind": "member" }), false, "no project at all");
  assert.equal(disc({ project: "", "origin.kind": "member" }), false, "an empty project");
  assert.equal(disc({ project: null, "origin.kind": "member", "assistant.contact_id": "con_1" }), false, "an Assistant's thread");
  assert.equal(disc({ project: P, role: "rol_hive", "origin.kind": "hub", "origin.hidden": true, pinned: true }), false, "a hidden check-in");
  assert.match(search, /has\(str\(t\.title\)\) && !hubCheckIn\(t\["origin\.hidden"\]\) && isSearchDiscussion\(t, r, id\) === disc/, "and is left out of Threads too; a title that does not match is passed over first");
});

test("Search reads every thread by its picked fields, one subscription, never a row each", () => {
  assert.match(search, /const threads = usePicks\(\(\) => \(\{ kind: "thread" \}\), \[\.\.\.SEARCH_THREAD_FIELDS\]\);/);
  assert.doesNotMatch(search, /useRows\("thread"/);
  assert.doesNotMatch(search, /inDiscussions/, "the Agent Activity page's own rule is not Search's");
  assert.match(search, /useListLoaded\(\(\) => \(\{ kind: "role", where: \{ project_role: "hive" \} \}\)\)/);
  assert.match(search, /useListLoaded\(\(\) => \(\{ kind: "role", where: \{ "scope\.kind": "workspace" \} \}\)\)/);
  assert.match(search, /return h && w \? \{ hive: new Set\(h\), workspace: new Set\(w\) \} : undefined;/);
});

test("the fields Search picks: what tells a discussion apart, the title and the last turn, each once, each in a slim thread row", () => {
  const f = order.SEARCH_THREAD_FIELDS;
  assert.equal(new Set(f).size, f.length, "each once");
  for (const x of [...LISTED_BY, "title", "last_turn.at", "last_at"]) assert.ok(f.includes(x), x);
  // `joined_at` (G15) among them: a row at rest asks nothing more of the hub.
  assert.ok(f.includes("joined_at") && SLIM_THREAD.includes("joined_at"));
  for (const x of f) assert.ok(SLIM_THREAD.includes(x.split(".")[0]), `${x} is held in a slim row`);
});

test("G15: an unpinned agent's Hive discussion a member wrote in is a discussion at rest to the Sidebar and Search alike, as to the hub", () => {
  // The hub's row, whole, as `Thread::members_discussion` reads it, and cut to what a list draws, as a device holds it at rest.
  const member = { kind: "member", member: "mem_1" };
  const agent = { kind: "thread", thread: "thr_hive" };
  const pick = (row) => Object.fromEntries(order.SEARCH_THREAD_FIELDS.map((f) => [f, f.split(".").reduce((v, k) => (v && typeof v === "object" ? v[k] : undefined), row)]).filter(([, v]) => v !== undefined));
  const hubSays = (row) => !["thread", "hub"].includes(row.origin?.kind) || !!row.pinned || row.joined_at != null || row.turn_by?.kind === "member";
  for (const origin of [{ kind: "thread", thread: "thr_hive" }, { kind: "hub", why: "A wake" }]) {
    for (const state of ["warm", "asleep", "queued", "running"]) {
      const base = { id: `thr_${origin.kind}_${state}`, project: P, role: "rol_hive", title: "Pricing plan", state, origin, pinned: false };
      for (const [what, row, want] of [
        ["a member wrote in it, an agent's turn since", { ...base, joined_at: 1_000, turn_by: agent }, true],
        ["a member wrote in it, its turn theirs", { ...base, joined_at: 1_000, turn_by: member }, true],
        ["nobody wrote in it", { ...base, turn_by: agent }, false],
      ]) {
        const held = pick(cut(row));
        const label = `${origin.kind}, ${state}: ${what}`;
        assert.equal(hubSays(row), want, `${label}: the hub`);
        assert.equal(listedThread(held, ROLES, row.id), want, `${label}: the Sidebar`);
        assert.equal(disc(held), want, `${label}: Search`);
      }
    }
  }
});

test("lastTurnAt reads a picked row's dotted last_turn.at and a whole row's nested one, else last_at", () => {
  assert.equal(lastTurnAt({ "last_turn.at": 5_000, last_at: 9_000 }), 5_000, "picked");
  assert.equal(lastTurnAt({ last_turn: { at: 5_000 }, last_at: 9_000 }), 5_000, "whole");
  assert.equal(lastTurnAt({ "last_turn.at": null, last_at: 9_000 }), 9_000, "picked, no turn yet");
  assert.equal(lastTurnAt({ last_turn: null, last_at: 9_000 }), 9_000, "whole, no turn yet");
  assert.equal(lastTurnAt({}), 0, "never spoke");
});

test("Discussions and Threads are split by the one rule, then the thread text after them, each thread once", () => {
  assert.match(search, /const disc = threadHits\(true\);\s*const rest = threadHits\(false\);/);
  assert.match(search, /const d = withText\("discussions", disc, rest\.map\(\(h\) => h\.id\)\);/);
  assert.match(search, /const r = withText\("threads", rest, \[\.\.\.disc\.map\(\(h\) => h\.id\), \.\.\.d\.hits\.map\(\(h\) => h\.id\)\]\);/);
  assert.match(search, /return \{ discussions: d, threads: r \};/);
});

// ---- Settings 1: Search's way in --------------------------------------------------------------------------------

test("Go to Settings opens #/settings at Home and a project's own page in a project; no window", () => {
  assert.doesNotMatch(search, /openSystem/);
  assert.match(search, /\["common\.settings", \{ kind: "settings-page" \}\]/);
  assert.match(search, /go\(project \? settingsAt\("projects", project\) : settingsAt\(\)\)/);
  // Roles is still the project's own page.
  assert.match(search, /\["common\.roles", \{ kind: "roles" \}\]/);
});

test("P2-1: a drop that lifted a head by the mouse does not fold it; the click after it is ignored", () => {
  assert.match(search, /let dragged = false;/);
  assert.match(search, /const end = \(\) => \(\(dragged = up && !grip\), stop\(up\)\);/);
  assert.match(search, /onClick=\{\(\) => \(dragged \? \(dragged = false\) : prefs\.fold\(g\(\)\.cat, !isFolded\(\)\)\)\}/);
});

test("a refused order or fold goes back to what the member's row says, and says Not saved", () => {
  assert.match(search, /\(a\) => a\.ok \|\| \(setOrder\(null\), setFolded\(null\), toast\("Not saved"\)\)/);
});
