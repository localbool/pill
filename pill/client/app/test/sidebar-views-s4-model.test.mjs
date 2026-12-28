// Views and pinned Deliverables on the sidebar (Sidebar Pages S4), their rules with no page: which rows a sidebar draws
// and in what order, the cap (five, three on a phone) and the open row kept in sight past it, `All views (N)`, a
// reorder's one command, the actions waiting for their machine's owner, the words a row and an Inbox ask say, and the
// addresses (`#/view/<slug>`, `#/views`, each in a project too). Also the dock stepping aside on a View and the phone's
// Home column drawing its list once anything is pinned there.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const M = await load("views/model");

const row = (id, extra = {}) => ({ id, slug: id.replace(/^spg_/, "").toLowerCase(), title: id, icon: "table", rank: "000010", status: "pinned", version: 1, created_at: 1, updated_at: 1, ...extra });
const ids = (rows) => rows.map((v) => v.id);

test("a synced row read as a View; anything else dropped", () => {
  const v = M.viewOf({ id: "spg_a", project: "prj_1", slug: "habits", title: "Habits", icon: "check-square", layout: "reading", rank: "00000A", status: "archived", version: 3, ever_pinned: false, last_good_version: 2, actions: [{ name: "pull", target_node: "nod_1", dataset: "rows", closure_sha256: "sha256:x", schedule_ms: 60000 }], versions: [{ version: 1, at: 5, note: "first" }], approved: [{ closure_sha256: "sha256:x", node: "nod_1" }], rev: 9 });
  assert.equal(v.id, "spg_a");
  assert.equal(v.project, "prj_1");
  assert.equal(v.deliverable, null);
  assert.equal(v.layout, "reading");
  assert.equal(v.status, "archived");
  assert.equal(v.ever_pinned, false);
  assert.equal(v.last_good_version, 2);
  assert.equal(v.actions[0].interpreter, "sh", "an action's interpreter defaults to sh");
  assert.equal(v.actions[0].dataset, "rows");
  assert.equal(v.versions[0].note, "first");
  assert.equal(v.versions[0].by_thread, null);
  assert.equal(M.viewOf({ id: "spg_b", status: "weird", layout: "huge" }).status, "pinned", "an unknown status reads as on the sidebar");
  assert.equal(M.viewOf({ id: "spg_b", layout: "huge" }).layout, "wide");
  assert.equal(M.viewOf({ id: "spg_b" }).ever_pinned, true, "a row from before ever_pinned reads true, as the record's default");
  assert.equal(M.viewOf(null), null);
  assert.equal(M.viewOf({ slug: "no-id" }), null);
  assert.deepEqual(ids(M.viewsOf([{ id: "spg_1" }, null, { title: "x" }, { id: "spg_2" }])), ["spg_1", "spg_2"]);
  assert.equal(M.isPin({ deliverable: "del_1" }), true);
  assert.equal(M.isPin({ deliverable: null }), false);
});

test("the kit a version is drawn with: its own, else the live row's, else kit 2", () => {
  const v = M.viewOf(row("spg_k", { version: 3, kit_version: 3, versions: [{ version: 1, at: 1 }, { version: 2, at: 2, kit_version: 2 }, { version: 3, at: 3, kit_version: 3 }] }));
  assert.deepEqual([1, 2, 3].map((n) => M.kitAt(v, n)), [2, 2, 3]);
  // From before versions said theirs: the live one's is the row's, an earlier one's kit 2; none kept at all, the same.
  const old = M.viewOf(row("spg_o", { version: 2, kit_version: 1, versions: [{ version: 1, at: 1 }, { version: 2, at: 2 }] }));
  assert.deepEqual([1, 2].map((n) => M.kitAt(old, n)), [2, 1]);
  assert.equal(M.kitAt(M.viewOf(row("spg_n")), 1), 2);
});

test("a sidebar's own rows: pinned, its scope only, Views and Deliverables interleaved by rank", () => {
  const rows = M.viewsOf([
    row("spg_c", { rank: "000030" }),
    row("spg_a", { rank: "000010", deliverable: "del_1" }),
    row("spg_b", { rank: "000020" }),
    row("spg_h", { rank: "000005", status: "archived" }),
    row("spg_d", { rank: "000001", status: "draft" }),
    row("spg_p", { rank: "000002", project: "prj_1" }),
    row("spg_t2", { rank: "000040", created_at: 9 }),
    row("spg_t1", { rank: "000040", created_at: 3 }),
  ]);
  assert.deepEqual(ids(M.pinnedIn(rows, null)), ["spg_a", "spg_b", "spg_c", "spg_t1", "spg_t2"], "by rank, then by when made");
  assert.deepEqual(ids(M.pinnedIn(rows, "prj_1")), ["spg_p"]);
  assert.deepEqual(ids(M.allIn(rows, null)), ["spg_a", "spg_b", "spg_c", "spg_t1", "spg_t2", "spg_h", "spg_d"], "pinned, then hidden, then suggested");
  assert.equal(M.hasPinned(rows, null), true);
  assert.equal(M.hasPinned(rows, "prj_2"), false);
  assert.equal(M.hasPinned(M.viewsOf([row("spg_x", { status: "draft" })]), null), false, "a suggestion pins nothing");
  assert.equal(M.inScope({ project: undefined }, null), true, "no project is Home's");
  assert.equal(M.scopeOf({ project: null }), null);
});

test("the slot: five rows on the desktop, three on a phone, the open one kept past the fold, All views (N)", () => {
  assert.equal(M.viewCap(false), 5);
  assert.equal(M.viewCap(true), 3);
  assert.equal(M.VIEW_CAP_DESK, 5);
  assert.equal(M.VIEW_CAP_PHONE, 3);
  const seven = M.viewsOf(Array.from({ length: 7 }, (_, i) => row(`spg_${i}`, { rank: `00000${i}` })));
  const desk = M.slotOf(seven, null, 5, null);
  assert.deepEqual(ids(desk.rows), ["spg_0", "spg_1", "spg_2", "spg_3", "spg_4"]);
  assert.equal(desk.all, 7, "every row of the scope");
  const phone = M.slotOf(seven, null, 3, null);
  assert.deepEqual(ids(phone.rows), ["spg_0", "spg_1", "spg_2"]);
  assert.equal(phone.all, 7);
  const open = M.slotOf(seven, null, 3, "spg_6");
  assert.deepEqual(ids(open.rows), ["spg_0", "spg_1", "spg_6"], "the open row stays in sight past the cap, in the cap's last place");
  assert.equal(open.all, 7);
  // The slot keeps its height whichever row is open (#23868): never a row more than the cap, on a desktop or a phone.
  for (const cap of [3, 5]) {
    const shut = M.slotOf(seven, null, cap, null).rows.length;
    for (let i = 0; i < 7; i++) {
      const at = M.slotOf(seven, null, cap, `spg_${i}`);
      assert.equal(at.rows.length, shut, `cap ${cap}, spg_${i} open: ${ids(at.rows)}`);
      assert.ok(ids(at.rows).includes(`spg_${i}`), `cap ${cap}: spg_${i} open is in sight`);
      assert.equal(at.all, 7);
    }
  }
  const deskOpen = M.slotOf(seven, null, 5, "spg_5");
  assert.deepEqual(ids(deskOpen.rows), ["spg_0", "spg_1", "spg_2", "spg_3", "spg_5"], "the sixth open on a desktop takes the fifth's place");
  // Six pinned and a hidden one at the desktop's cap: the sixth open still keeps five rows.
  const sixHidden = M.viewsOf([...Array.from({ length: 6 }, (_, i) => row(`spg_${i}`, { rank: `00000${i}` })), row("spg_h", { status: "archived" })]);
  assert.equal(M.slotOf(sixHidden, null, 5, "spg_5").rows.length, 5);
  assert.equal(M.slotOf(sixHidden, null, 5, "spg_5").all, 7);
  assert.deepEqual(ids(M.slotOf(seven, null, 3, "spg_1").rows), ["spg_0", "spg_1", "spg_2"], "an open row already shown is not drawn twice");
  // Under the cap with nothing hidden: no All views row.
  const two = M.viewsOf([row("spg_a"), row("spg_b", { rank: "000011" })]);
  assert.deepEqual(M.slotOf(two, null, 5, null), { rows: M.pinnedIn(two, null), all: null });
  // Under the cap with a hidden View and a suggestion: All views counts them too.
  const some = M.viewsOf([row("spg_a"), row("spg_h", { status: "archived" }), row("spg_d", { status: "draft" })]);
  assert.equal(M.slotOf(some, null, 5, null).all, 3);
  // Nothing pinned: nothing at all, not even All views for a hidden one.
  assert.deepEqual(M.slotOf(M.viewsOf([row("spg_h", { status: "archived" })]), null, 5, null), { rows: [], all: null });
  // Hive #22269 (P2-4): Home on a desktop or an iPad keeps All views alone for hidden or suggested rows; never empty.
  assert.deepEqual(M.slotOf(M.viewsOf([row("spg_h", { status: "archived" }), row("spg_d", { status: "draft" })]), null, 5, null, true), { rows: [], all: 2 });
  assert.deepEqual(M.slotOf([], null, 5, null, true), { rows: [], all: null });
  // And with some pinned, under the cap: Home on a desktop or an iPad still draws All views (N), its only way there.
  const three = M.viewsOf([row("spg_a"), row("spg_b"), row("spg_c")]);
  assert.equal(M.slotOf(three, null, 5, null, true).all, 3);
  assert.equal(M.slotOf(three, null, 5, null).all, null, "a project's (or the phone's) slot keeps it for when something is left out");
  // Another scope's rows never count.
  const mixed = M.viewsOf([row("spg_a"), row("spg_p", { project: "prj_1" }), row("spg_q", { project: "prj_1", status: "archived" })]);
  assert.equal(M.slotOf(mixed, null, 5, null).all, null);
  assert.equal(M.slotOf(mixed, "prj_1", 5, null).all, 2);
  // A project's slot (`hiddenAll`, owner 19 Dec 2026: Views left the project's `…` menu): its only way to All views.
  assert.deepEqual(M.slotOf([], "prj_1", 5, null, false, true), { rows: [], all: null }, "no rows: nothing drawn");
  assert.deepEqual(M.slotOf(M.viewsOf([row("spg_p")]), "prj_1", 5, null, false, true), { rows: [], all: null }, "another scope's rows: nothing drawn");
  const hidden = M.viewsOf([row("spg_h", { project: "prj_1", status: "archived" }), row("spg_d", { project: "prj_1", status: "draft" })]);
  assert.deepEqual(M.slotOf(hidden, "prj_1", 5, null, false, true), { rows: [], all: 2 }, "hidden or suggested alone: All views (N) alone, never orphaned");
  assert.deepEqual(M.slotOf(hidden, "prj_1", 5, null), { rows: [], all: null }, "without hiddenAll, as before");
  const pinned2 = M.viewsOf([row("spg_a", { project: "prj_1" }), row("spg_b", { project: "prj_1", rank: "000011" })]);
  assert.deepEqual(M.slotOf(pinned2, "prj_1", 5, null, false, true), { rows: M.pinnedIn(pinned2, "prj_1"), all: null }, "pinned under the cap, nothing hidden: the pinned rows alone");
  const pinnedHidden = M.viewsOf([row("spg_a", { project: "prj_1" }), row("spg_h", { project: "prj_1", status: "archived" })]);
  assert.deepEqual(ids(M.slotOf(pinnedHidden, "prj_1", 5, null, false, true).rows), ["spg_a"]);
  assert.equal(M.slotOf(pinnedHidden, "prj_1", 5, null, false, true).all, 2, "pinned and hidden: All views (N)");
  const four = M.viewsOf(Array.from({ length: 4 }, (_, i) => row(`spg_${i}`, { project: "prj_1", rank: `00000${i}` })));
  assert.deepEqual(ids(M.slotOf(four, "prj_1", 3, null, false, true).rows), ["spg_0", "spg_1", "spg_2"]);
  assert.equal(M.slotOf(four, "prj_1", 3, null, false, true).all, 4, "past the cap: All views (N)");
});

test("a View by its address, a Deliverable's one pin, the addresses", () => {
  const rows = M.viewsOf([row("spg_a", { slug: "habits" }), row("spg_b", { slug: "habits", project: "prj_1" }), row("spg_c", { slug: "q4", deliverable: "del_9", project: "prj_1" })]);
  assert.equal(M.viewAt(rows, null, "habits").id, "spg_a");
  assert.equal(M.viewAt(rows, "prj_1", "habits").id, "spg_b", "a slug is unique on its own sidebar only");
  assert.equal(M.viewAt(rows, "prj_2", "habits"), null);
  assert.equal(M.pinOf(rows, "del_9", "prj_1").id, "spg_c");
  assert.equal(M.pinOf(rows, "del_9", null), null);
  assert.equal(M.viewHash(null, "habits"), "#/view/habits");
  assert.equal(M.viewHash("prj_1", "release board"), "#/p/prj_1/view/release%20board");
  assert.equal(M.viewsHash(null), "#/views");
  assert.equal(M.viewsHash("prj_1"), "#/p/prj_1/views");
});

test("a row's icon is one of the strokes, else its kind's; its title never empty", () => {
  const known = ["table", "file-text", "layout-dashboard"];
  assert.equal(M.iconOf({ icon: "table", deliverable: null }, known), "table");
  assert.equal(M.iconOf({ icon: "rocket", deliverable: null }, known), M.VIEW_ICON_DEFAULT);
  assert.equal(M.iconOf({ icon: "", deliverable: "del_1" }, known), M.PIN_ICON_DEFAULT);
  assert.equal(M.titleOf({ title: "  ", deliverable: null }), "Untitled view");
  assert.equal(M.titleOf({ title: "", deliverable: "del_1" }), "Deliverable");
  assert.equal(M.titleOf({ title: " Habits ", deliverable: null }), "Habits");
});

test("a reorder is one command: before its new next row, else after its new previous one", () => {
  const order = ["a", "b", "c", "d"];
  assert.deepEqual(M.reorderOf(order, "d", 0), { page: "d", before: "a" });
  assert.deepEqual(M.reorderOf(order, "a", 3), { page: "a", after: "d" }, "to the end");
  assert.deepEqual(M.reorderOf(order, "a", 1), { page: "a", before: "c" }, "an index into the list without it");
  assert.equal(M.reorderOf(order, "b", 1), null, "where it was");
  assert.equal(M.reorderOf(order, "x", 0), null, "not in the list");
  assert.deepEqual(M.reorderOf(order, "b", 99), { page: "b", after: "d" }, "past the end lands at the end");
  assert.deepEqual(M.stepOf(order, "c", -1), { page: "c", before: "b" });
  assert.deepEqual(M.stepOf(order, "b", 1), { page: "b", before: "d" });
  assert.deepEqual(M.stepOf(order, "c", 1), { page: "c", after: "d" });
  assert.equal(M.stepOf(order, "a", -1), null, "nowhere above the first");
  assert.equal(M.stepOf(order, "d", 1), null, "nowhere below the last");
  assert.equal(M.reorderOf(["a"], "a", 0), null);
});

test("actions waiting for their machine's owner, and the ones Refresh runs", () => {
  const v = M.viewOf({
    id: "spg_a",
    actions: [
      { name: "pull", target_node: "nod_1", closure_sha256: "sha256:1", dataset: "rows" },
      { name: "push", target_node: "nod_1", closure_sha256: "sha256:2" },
      { name: "moved", target_node: "nod_2", closure_sha256: "sha256:1" },
      { name: "local", closure_sha256: "sha256:3" },
    ],
    approved: [{ closure_sha256: "sha256:1", node: "nod_1" }],
  });
  assert.deepEqual(M.pendingActions(v).map((a) => a.name), ["push", "moved"], "approved per closure and per node");
  assert.deepEqual(M.refreshable(v).map((a) => a.name), ["pull"]);
});

test("the words: freshness, a row's state and kind, a rename, a View's route, an ask a View raised", () => {
  const now = 10 * 86_400_000;
  assert.equal(M.freshnessOf(0, now), "");
  assert.equal(M.freshnessOf(now - 10_000, now), "Updated just now");
  assert.equal(M.freshnessOf(now - 5 * 60_000, now), "Updated 5 min ago");
  assert.equal(M.freshnessOf(now - 3 * 3_600_000, now), "Updated 3 h ago");
  assert.equal(M.freshnessOf(now - 86_400_000, now), "Updated yesterday");
  assert.equal(M.freshnessOf(now - 4 * 86_400_000, now), "Updated 4 days ago");
  assert.equal(M.stateWord({ status: "pinned" }), "");
  assert.equal(M.stateWord({ status: "archived" }), "Hidden");
  assert.equal(M.stateWord({ status: "draft" }), "Suggested");
  assert.equal(M.kindWord({ deliverable: null }), "View");
  assert.equal(M.kindWord({ deliverable: "del_1" }), "Deliverable");
  assert.equal(M.renamedTitle("  Cash   flow ", "Money"), "Cash flow");
  assert.equal(M.renamedTitle("Money", "Money"), null);
  assert.equal(M.renamedTitle("   ", "Money"), null);
  assert.equal(M.renamedTitle("x".repeat(80), "Money").length, M.VIEW_TITLE_MOST);
  assert.deepEqual(M.routeParams(new URLSearchParams("week=12&tab=open")), { week: "12", tab: "open" });
  assert.deepEqual(M.routeParams({ "bad key": "1", ok: "yes", nl: "a\nb", long: "x".repeat(600) }), { ok: "yes" });
  assert.equal(Object.keys(M.routeParams(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`k${i}`, "v"])))).length, 32);
  assert.deepEqual(M.routeParams(null), {});
  const rows = M.viewsOf([row("spg_a", { title: "Habits" })]);
  const at = M.pageAttribution({ by: { kind: "page", page: "spg_a", member: "mem_1" }, at: 1 }, rows);
  assert.equal(at.title, "Habits");
  assert.equal(at.view.id, "spg_a");
  assert.equal(at.member, "mem_1");
  const gone = M.pageAttribution({ by: { kind: "page", page: "spg_gone", member: "mem_1" } }, rows);
  assert.equal(gone.title, "", "a View gone or hidden from this member is named by no title");
  assert.equal(gone.view, null);
  assert.equal(M.pageAttribution({ by: { kind: "thread", thread: "thr_1" } }, rows), null);
  assert.equal(M.pageAttribution(null, rows), null);
  assert.equal(M.viaWords("Habits"), "via view “Habits”");
  assert.equal(M.viaWords(""), "via a view");
});

test("the copy is the locked glossary's: View and Views, never a Sidebar page, a Page or a Node", async () => {
  const { readFileSync } = await import("node:fs");
  const { resolve, dirname } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const src = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../src/views/model.ts"), "utf8");
  // Only the strings a screen draws: double-quoted and backticked literals.
  const said = [...src.matchAll(/"([^"\n]*)"|`([^`\n]*)`/g)].map((m) => m[1] ?? m[2]).join("\n");
  assert.doesNotMatch(said, /Sidebar page|\bPage\b|\bNode\b/);
});

// ------------------------------------------------------------------------------------------------ the addresses

test("route: All views and a View, at Home and in a project, round trip; a View's own route is its query", async () => {
  const g = globalThis;
  const keep = { location: g.location, window: g.window, history: g.history };
  g.location = { hash: "" };
  g.history = { state: null, replaceState() {}, pushState() {}, back() {} };
  g.window = { matchMedia: () => ({ matches: false, addEventListener() {} }), addEventListener() {} };
  try {
    const { parseHash, hashOf, parentOf } = await load("route", { "./sync": "const the = () => ({ view() {} }); const warm = () => {};" });
    const cases = [
      ["#/views", { project: null, screen: { kind: "views" } }],
      ["#/p/prj_a/views", { project: "prj_a", screen: { kind: "views" } }],
      ["#/view/habits", { project: null, screen: { kind: "view", slug: "habits" } }],
      ["#/p/prj_a/view/release-board", { project: "prj_a", screen: { kind: "view", slug: "release-board" } }],
      ["#/p/prj_a/view/release-board?week=12", { project: "prj_a", screen: { kind: "view", slug: "release-board", params: { week: "12" } } }],
    ];
    for (const [hash, place] of cases) {
      assert.deepEqual(parseHash(hash), place, hash);
      assert.equal(hashOf(place), hash, `${hash} written back`);
      assert.deepEqual(parseHash(hashOf(place)), place, `${hash} round trip`);
    }
    // A View's route never writes what the app cannot read back.
    assert.equal(hashOf({ project: null, screen: { kind: "view", slug: "h", params: { ok: "1", "bad key": "x", nl: "a\nb" } } }), "#/view/h?ok=1");
    assert.deepEqual(parseHash("#/view/h?bad%20key=1&ok=2"), { project: null, screen: { kind: "view", slug: "h", params: { ok: "2" } } });
    // A View opened cold (a link, a reload) climbs to All views, and All views to its project (spec #31374): the
    // phone's drawer, its old Back, is gone. Opened from the sidebar, Back returns there first (the session's stack).
    assert.deepEqual(parentOf({ project: "prj_a", screen: { kind: "view", slug: "x" } }), { project: "prj_a", screen: { kind: "views" } });
    assert.deepEqual(parentOf({ project: "prj_a", screen: { kind: "views" } }), { project: "prj_a", screen: { kind: "none" } });
    assert.equal(parentOf({ project: null, screen: { kind: "views" } }), null, "Home's All views is a root");
    // Neighbours as they were.
    assert.deepEqual(parseHash("#/p/prj_a/roles"), { project: "prj_a", screen: { kind: "roles" } });
    assert.deepEqual(parseHash("#/page/pag_1"), { project: null, screen: { kind: "deliverable", id: "pag_1", page: true } }, "an agent's older page is still a Deliverable");
  } finally {
    Object.assign(g, keep);
  }
});

test("the dock steps aside on a View (its frame runs to the foot), and stays on All views", async () => {
  const D = await load("shell/dock");
  assert.equal(D.dockShown({ project: null, screen: { kind: "view", slug: "habits" } }), false);
  assert.equal(D.dockShown({ project: "prj_a", screen: { kind: "view", slug: "q4" } }), false);
  assert.equal(D.dockShown({ project: "prj_a", screen: { kind: "views" } }), true);
  assert.equal(D.dockState({ project: null, screen: { kind: "view", slug: "habits" } }, true).shown, true, "the drawer over it keeps the dock");
});

test("the phone's Home column lists only what is pinned there, and no row the dock or More has", async () => {
  const C = await load("shell/columnNav");
  assert.equal(C.columnNavShown(true, false).list, false, "no list with nothing pinned");
  assert.equal(C.columnNavShown(true, false, true).list, true, "the pins bring it back");
  const home = C.columnNavShown(true, false, true);
  assert.deepEqual([home.overview, home.inbox, home.assistant, home.routines, home.files, home.usage], [false, false, false, false, false, false], "no built-in row comes back with it");
  assert.equal(C.columnNavShown(true, true, false).list, true, "a phone's project keeps Overview, Routines, Wiki, Roles");
  assert.equal(C.columnNavShown(false, false, false).list, true);
});

// ---------------------------------------------------------------------------------------- Step 4 (Review 1 #22192)

test("P1-1: a View's manifest layout reaches its frame as the measure of a bare .u-page", () => {
  assert.equal(M.layoutCss("full").trim(), ".u-page:not([data-layout]) { max-width: none; }");
  assert.equal(M.layoutCss("wide").trim(), ".u-page:not([data-layout]) { max-width: calc(960px + 2 * var(--u-gutter)); }");
  // Reading is the kit's own measure: nothing added. A page that names its own layout keeps it either way.
  assert.equal(M.layoutCss("reading"), "");
  for (const l of ["full", "wide", "reading"]) assert.doesNotMatch(M.layoutCss(l), /<\/style/i);
});

test("P1-1: the frame's faces are data: rules for the faces that loaded", async () => {
  const F = await load("views/fonts");
  assert.equal(F.base64Of(new Uint8Array([104, 105])), "aGk=");
  const big = new Uint8Array(0x8000 * 3 + 7).fill(65);
  assert.equal(F.base64Of(big), Buffer.from(big).toString("base64"));
  assert.equal(F.faceRule("Instrument Sans", "400 700", ""), "");
  const rule = F.faceRule("Instrument Sans", "400 700", "AAAA");
  assert.match(rule, /^@font-face\{font-family:"Instrument Sans";src:url\(data:font\/woff2;base64,AAAA\) format\("woff2"\);font-weight:400 700;/);
});

test("P2-1: a moved View or pin follows the slug the hub answered with", async () => {
  const C = await load("views/commands", { "../sync": "const send = () => ({ answer: Promise.resolve({ ok: true }) });", "../shell/refusals": "const plainWords = (_r, f) => f;" });
  assert.equal(C.slugIn({ kind: "sidebar_page", id: "spg_X", slug: "del-01ma1abc", version: 1 }), "del-01ma1abc");
  assert.equal(C.slugIn({ kind: "done" }), null);
  assert.equal(C.slugIn(null), null);
  assert.equal(C.slugIn({ slug: "" }), null);
  // Move to… sends the sidebar alone, never the slug it has (#21469 Note 1: S7-f re-slugs a pin moved out).
  const src = (await import("node:fs")).readFileSync(new URL("../src/views/commands.ts", import.meta.url), "utf8");
  assert.match(src, /export const moveView = \(page: string, project: string \| null\) => act\("sidebar_page\.update_meta", \{ page, \.\.\.scopeArgs\(project\) \}\);/);
});

test("M3: the hub's [via view …] lead comes off an ask a View raised, and only off one", async () => {
  const L = await load("asks/lead");
  const page = { by: { kind: "page", page: "spg_X", member: "mem_X" } };
  assert.equal(L.withoutViewLead('[via view "Habits" v3] Log today\'s walk?', page), "Log today's walk?");
  // The title as the member named it: quotes and brackets kept by the hub, raw.
  assert.equal(L.withoutViewLead('[via view "The "big" board [beta]" v12] Close them?', page), "Close them?");
  // A thread's ask that quotes the words keeps them.
  assert.equal(L.withoutViewLead('[via view "Habits" v3] Log it?', { by: { kind: "thread", thread: "thr_X" } }), '[via view "Habits" v3] Log it?');
  assert.equal(L.contextOf({ brief: { context: '  [via view "Habits" v3] Log it?  ' }, raised: page }), "Log it?");
  assert.equal(L.contextOf({ brief: { context: "Plain." } }), "Plain.");
});

test("a built-in View's newer version: read from the hub's answer, never for an edited View or one read at another version", () => {
  const stock = (id, state, version = 1) => M.viewOf({ id, version, origin: { template_id: "video_production.delivery_matrix", template_version: "1.0.0", state } });
  const [kept, fork, custom] = [stock("spg_a", "built_in"), stock("spg_b", "forked"), M.viewOf({ id: "spg_c", version: 1 })];
  const updates = M.stockUpdatesIn({ updates: [{ page: "spg_a", version: 1, from: "1.0.0", to: "1.0.1" }, { page: "spg_b", version: 1, from: "1.0.0", to: "1.0.1" }, { page: "spg_c", version: 1 }, null] });
  assert.deepEqual(updates.map((u) => u.page), ["spg_a", "spg_b"], "one with no version to go to is dropped");
  assert.equal(M.updateOf(updates, kept).to, "1.0.1");
  assert.equal(M.updateOf(updates, fork), null, "edited: the member's own");
  assert.equal(M.updateOf(updates, custom), null);
  assert.equal(M.updateOf(updates, stock("spg_a", "built_in", 2)), null, "published again since it was read");
  for (const answer of [null, undefined, {}, { updates: "x" }, []]) assert.deepEqual(M.stockUpdatesIn(answer), []);
  // What is asked about: the built-in Views alone, each at its version, whatever their order; nothing to ask, no key.
  assert.equal(M.stockAsk([custom, fork]), "");
  assert.equal(M.stockAsk([stock("spg_z", "built_in", 3), kept, fork]), "spg_a@1,spg_z@3");
});
