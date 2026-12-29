// A View named in a message (`view_ref`): the pure parts. Its ID is an entity's; a hub from before it is sent the ID as
// words and offered no View; the @ list and Attach reference offer the Views a thread may be told of; a chip reads the
// device's `sidebar_page` row (and a wiki doc's its `wiki_page` one) and opens the View at its own address; a sidebar row
// is dragged as what it names, or only put in order. The app against a real hub: view-refs-browser.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pathToFileURL } from "node:url";
import { load, loadMany } from "./ts.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(here, "../src");
const read = (p) => readFileSync(join(SRC, p), "utf8");
const J = JSON.stringify;
const id = (kind, n) => `${kind}_${String(n).padStart(26, "0")}`;
const SPG = "spg_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const NTC = "ntc_01ARZ3NDEKTSV4RRFFQ69G5FAW";
const THR = "thr_01ARZ3NDEKTSV4RRFFQ69G5FAX";
const WK = "wk_01ARZ3NDEKTSV4RRFFQ69G5FAY";
const OPEN = id("prj", 1), OTHER = id("prj", 2), VAULT = id("prj", 3), CMP = id("cmp", 1);
const view = (n, title, more = {}) => ({ id: id("spg", n), title, slug: `view-${n}`, icon: "kanban", status: "pinned", rank: String(n).padStart(4, "0"), version: 1, created_at: n, updated_at: n, ...more });

test("a View's ID is an entity's: pasted, it is a chip that goes as a reference; in code it stays words", async () => {
  const [I, M] = await loadMany(["attach/entityIds", "thread/composerModel"]);
  assert.equal(I.kindOfId(SPG), "view");
  assert.equal(I.kindOfId(SPG.replace("spg", "spe")), null, "an entry of a View is none");
  assert.ok(M.REF_KINDS.includes("view"));
  assert.equal(M.KIND_WORDS.view, "View");
  const words = [`See ${SPG}, not \`${SPG}\``];
  const { content, made } = M.pasteReplacement(words, { start: 0, end: words[0].length }, new Map([[SPG, { kind: "view", id: SPG, title: "Release board" }]]));
  assert.equal(made, 1);
  const sent = M.serialize(content);
  assert.equal(sent.text, `See [[pill:ref:view:${SPG}]], not \`${SPG}\``);
  assert.deepEqual(sent.refs, [{ kind: "view", id: SPG }]);
});

test("a row is read by the kind the copy keeps it under, never by the reference's word", async () => {
  const I = await load("attach/entityIds");
  const kinds = I.ENTITY_KINDS.map((k) => [k, I.rowKindOf(k)]).filter(([k, r]) => k !== r);
  assert.deepEqual(kinds, [["wiki", "wiki_page"], ["view", "sidebar_page"]]);
  // Each of them a kind the sync package keeps.
  const frames = readFileSync(resolve(here, "../../sync/src/frames.ts"), "utf8");
  for (const k of ["thread", "project", "outcome", "item", "ask", "page", "routine", "wiki", "notice", "view"]) assert.match(frames, new RegExp(`"${I.rowKindOf(k)}"`), k);
});

test("a hub from before `view_ref` is sent a View's ID as words, never a reference to it; each gate is its own", async () => {
  const [V, N, F] = await loadMany(["attach/viewRef", "attach/noticeRef", "attach/format"]);
  const refs = [{ kind: "notice", id: NTC }, { kind: "view", id: SPG }];
  const text = `See [[pill:ref:notice:${NTC}]] and [[pill:ref:view:${SPG}]].`;
  const args = (words, listed = [], inline = { refs }) => F.sendArgs(THR, words, [], listed, false, [], inline);
  assert.equal(V.viewRefOffered(), false, "until the hub said so, it does not");
  assert.deepEqual([args(text).text, args(text).refs], [`See ${NTC} and ${SPG}.`, []]);
  N.noticeRefOfferedBy(() => true);
  assert.deepEqual([args(text).text, args(text).refs], [`See [[pill:ref:notice:${NTC}]] and ${SPG}.`, [refs[0]]], "a hub that takes a notice alone");
  // Listed under the words, it is said after them, once.
  const listed = args("Look", [{ kind: "view", id: SPG, title: "Release board" }], {});
  assert.deepEqual([listed.text, listed.refs], [`Look\n${SPG}`, []]);
  assert.equal(V.plainViewChips(text.toLowerCase()), `see [[pill:ref:notice:${NTC.toLowerCase()}]] and ${SPG}.`, "in small letters, the same chip");
  V.viewRefOfferedBy(() => true);
  assert.deepEqual([args(text).text, args(text).refs], [text, refs]);
});

test("a message sent again to a hub from before `view_ref` names its View by ID", async () => {
  const [V, M] = await loadMany(["attach/viewRef", "thread/moveResume"]);
  const block = J({ v: 1, notes: [], refs: [{ kind: "view", id: SPG, title: "Release board", read_with: [] }], events: [] });
  const rawText = `Look\n\nAttached:\n- Reference to the view\n\n\`\`\`pill-attached\n${block}\n\`\`\``;
  const again = () => M.buildResendCommand(THR, { rawText, mentions: [], files: [], allowAttached: true }, null, () => null);
  assert.deepEqual([again().args.text, again().args.refs], [`Look\n${SPG}`, undefined]);
  V.viewRefOfferedBy(() => true);
  assert.deepEqual([again().args.text, again().args.refs], ["Look", [{ kind: "view", id: SPG }]]);
});

test("the hello says `view_ref`, the word the app reads the welcome for, and the hub's own", () => {
  const frames = readFileSync(resolve(here, "../../sync/src/frames.ts"), "utf8");
  assert.match(frames, /export const VIEW_REF = "view_ref";/);
  assert.match(frames, /export const FEATURES[^\n]*\bVIEW_REF\b/);
  assert.match(read("features.ts"), /VIEW_REF_FEATURE = "view_ref"/);
  assert.match(readFileSync(resolve(here, "../../../crates/proto/src/client.rs"), "utf8"), /VIEW_REF_FEATURE: &str = "view_ref"/);
});

test("a refused View is said as one, never by its id", async () => {
  const F = await load("attach/format");
  assert.equal(F.attachReason({ rejected: { why: "not_found", row: { kind: "sidebar_page", id: SPG } } }), "This thread can’t access that view");
  assert.equal(F.refIcon("view"), "i-layers");
});

// ------------------------------------------------------------------ what is offered

const world = {
  projects: [{ id: OPEN, name: "Launch" }, { id: OTHER, name: "Site" }, { id: VAULT, name: "Vault", compartment: CMP }],
  compartments: [{ id: CMP, name: "Clients", sealed: true }],
  threads: [],
  outcomes: [],
  items: [],
  views: [
    view(1, "Home errands"),
    view(2, "Site traffic", { project: OTHER, icon: "bar-chart" }),
    view(3, "Flaky tests", { project: OPEN, status: "draft", icon: "bug" }),
    view(5, "Release board", { project: OPEN }),
    view(4, "Open bugs", { project: OPEN, icon: "no-such-icon" }),
    view(6, "Old roadmap", { project: OPEN, status: "archived" }),
    view(7, "Budget.xlsx", { project: OPEN, deliverable: id("dlv", 1) }),
    view(8, "Runbook", { project: OPEN, wiki_page: WK }),
    view(9, "Vault numbers", { project: VAULT }),
  ],
};

test("the @ list's Views: its own project's first, pinned before suggested, by the sidebar's order; no pin, none hidden, none sealed", async () => {
  const C = await load("thread/citable");
  const listed = (to, rows = world) => C.citeGroupsOf({ row: null, ...to }, rows).find((g) => g.label === "Views")?.items ?? [];
  const titles = (to, rows) => listed(to, rows).map((c) => c.ref.title);
  assert.deepEqual(titles({ project: OPEN }), ["Open bugs", "Release board", "Flaky tests", "Home errands", "Site traffic"]);
  assert.deepEqual(titles({ project: null }), ["Home errands", "Site traffic", "Open bugs", "Release board", "Flaky tests"], "from Home, Home's own first");
  assert.deepEqual(titles({ project: VAULT }), ["Vault numbers"], "sealed work is offered its compartment's alone");
  const [bugs, board, flaky, home] = listed({ project: OPEN });
  assert.deepEqual(board, { key: `ref:view:${id("spg", 5)}`, ref: { kind: "view", id: id("spg", 5), title: "Release board" }, icon: "i-kanban", own: null, where: "Launch", mark: undefined });
  assert.equal(bugs.icon, "i-overview", "one the kit has not: a View's own default, as its sidebar row draws it");
  assert.deepEqual([flaky.where, flaky.mark, flaky.icon, home.where], ["Launch", "Suggested", "i-bug", "Home"], "Suggested apart from where it is, so a long name never cuts it");
  assert.ok(listed({ project: OPEN }).every((c) => C.isCiteKey(c.key)));
  assert.deepEqual(C.citeGroupsOf({ project: OPEN, row: null }, { ...world, views: undefined }), [], "a hub that takes none: no group");
  assert.equal(titles({ project: OPEN }, { ...world, views: Array.from({ length: 90 }, (_, i) => view(i + 10, `View ${i}`)) }).length, C.CITE_READ);
});

test("a View is offered no contact's conversation, and only its own side of a sealed wall", async () => {
  const S = await load("attach/refScope");
  const seen = (target) => world.views.filter(S.refScope(target, world).view).map((v) => v.title);
  assert.ok(!seen({ project: OPEN }).includes("Vault numbers") && seen({ project: OPEN }).includes("Home errands"));
  assert.deepEqual(seen({ project: VAULT }), ["Vault numbers"]);
  assert.deepEqual(seen({ project: null, threadRow: { id: THR, assistant: { contact_name: "Maya", contact_tier: "trusted" } } }), [], "a contact's conversation is told of none, as the hub has it");
  assert.ok(seen({ project: null, threadRow: { id: THR, assistant: { contact_name: "Sam", contact_tier: "owner" } } }).includes("Home errands"));
});

// ------------------------------------------------------------------ resolved, drawn and opened

async function entities() {
  const rows = new Map();
  const reads = [], gone = [];
  const answers = {};
  globalThis.__vrRead = async (name, args) => (reads.push(args.ids), { entities: Object.fromEntries(args.ids.filter((i) => answers[i]).map((i) => [i, answers[i]])) });
  globalThis.__vrThe = () => ({ row: (kind, key) => rows.get(`${kind}:${key}`) ?? null });
  globalThis.__vrGo = (...a) => gone.push(a[0]);
  const [E, V] = await loadMany(["attach/entities", "attach/viewRef"], {
    "solid-js": "const createSignal = (v) => { let x = v; return [() => x, (n) => { x = n; }]; };",
    "../route": "const go = (...a) => globalThis.__vrGo(...a), onLeave = () => () => {}, place = () => ({ project: null }), taskPlace = () => null;",
    "../sync": "const read = (...a) => globalThis.__vrRead(...a), the = () => globalThis.__vrThe();",
    "./userText": "const setTitles = () => {};",
  });
  return { E, V, rows, reads, gone, answers };
}

test("a View on the device resolves from its `sidebar_page` row, with its own icon, and opens at its own address", async () => {
  const { E, V, rows, reads, gone } = await entities();
  rows.set(`sidebar_page:${SPG}`, view(1, "Release board", { id: SPG, project: OPEN, slug: "release-board" }));
  assert.equal((await E.resolveIds([SPG])).get(SPG), undefined, "an older hub: no chip");
  assert.deepEqual([await E.resolveEntityDetail(SPG), E.entityDetail(SPG)], [null, undefined], "nor its card's facts");
  assert.deepEqual(reads, [], "and nothing asked of it");
  V.viewRefOfferedBy(() => true);
  const got = (await E.resolveIds([SPG])).get(SPG);
  assert.deepEqual([got.kind, got.title, got.project, got.state, got.slug, got.icon], ["view", "Release board", OPEN, "pinned", "release-board", "kanban"]);
  assert.deepEqual(reads, [], "from the device, asking nothing");
  assert.equal(E.refSymbol("view", SPG), "i-kanban");
  assert.equal(E.refSymbol("view", id("spg", 99)), "i-layers", "one not known: the Views' own");
  assert.equal(E.viewSymbol("constructor"), "i-layers", "never what an object has of itself");
  for (const symbol of ["i-kanban", "i-layers"]) assert.ok(read("design/sprite.svg").includes(`id="${symbol}"`), symbol);
  await E.openEntity("view", SPG);
  assert.deepEqual(gone.at(-1), { project: OPEN, screen: { kind: "view", slug: "release-board" } });
  assert.equal(E.entityOfRow("view", { id: SPG, title: "", slug: "x" }).title, "Untitled view", "as its sidebar row says it");
});

test("a View the device does not hold is the hub's; with no slug it opens its sidebar's All views, a pinned doc in the Wiki", async () => {
  const { E, V, rows, reads, gone, answers } = await entities();
  V.viewRefOfferedBy(() => true);
  answers[SPG] = { kind: "view", id: SPG, title: "Their board", project: OTHER, state: "draft", icon: "bug" };
  assert.equal((await E.resolveIds([SPG])).get(SPG).title, "Their board");
  assert.deepEqual(reads, [[SPG]]);
  assert.equal(E.refSymbol("view", SPG), "i-bug");
  await E.openEntity("view", SPG);
  assert.deepEqual(gone.at(-1), { project: OTHER, screen: { kind: "views" } });
  const pin = id("spg", 8);
  rows.set(`sidebar_page:${pin}`, view(8, "Runbook", { project: OPEN, wiki_page: WK, slug: "runbook-pin" }));
  await E.openEntity("view", pin);
  assert.deepEqual(gone.at(-1), { project: OPEN, screen: { kind: "view", slug: "runbook-pin" } }, "its doc not known: at its own address, which leads on");
  rows.set(`wiki_page:${WK}`, { id: WK, title: "Runbook", slug: "ops/runbook", project: OPEN });
  await E.openEntity("view", pin);
  assert.deepEqual(gone.at(-1), { project: OPEN, screen: { kind: "wiki", slug: "ops/runbook" } });
});

test("a wiki doc resolves from the device's `wiki_page` row; a contact's is never a chip from it", async () => {
  const { E, rows, reads } = await entities();
  rows.set(`wiki_page:${WK}`, { id: WK, title: "Conventions", slug: "conventions", project: OPEN });
  assert.deepEqual([(await E.resolveIds([WK])).get(WK)?.title, reads.length], ["Conventions", 0]);
  const theirs = "wk_01ARZ3NDEKTSV4RRFFQ69G5FAZ";
  rows.set(`wiki_page:${theirs}`, { id: theirs, title: "About Maya", slug: "about", contact: "ctc_1" });
  assert.equal((await E.resolveIds([theirs])).get(theirs), undefined);
  assert.deepEqual(reads, [[theirs]], "the hub says whether it is one");
});

test("a card says where a View stands in All views' own words", async () => {
  const M = await load("attach/entityMeta");
  assert.deepEqual(["pinned", "draft", "archived", ""].map(M.viewStateLabel), ["Pinned", "Suggested", "Hidden", ""]);
  assert.equal(M.KIND_LABEL.view, "View");
});

// ------------------------------------------------------------------ an icon of its own

const GITHUB = { kind: "brand", brand: "github" };
const AT = `sha256:${"a".repeat(64)}`;

test("a View's own icon goes with it, from the device's row or the hub's answer, in the lists and to its chip; one not known is none", async () => {
  const C = await load("thread/citable");
  const own = view(5, "Release board", { project: OPEN, icon_custom: GITHUB });
  const views = C.citeGroupsOf({ project: OPEN, row: null }, { ...world, views: [own, view(4, "Open bugs", { project: OPEN })] }).find((g) => g.label === "Views").items;
  assert.deepEqual(views.map((c) => [c.ref.title, c.icon, c.own]), [["Open bugs", "i-kanban", null], ["Release board", "i-kanban", GITHUB]], "the kit's kept beside it");
  assert.match(read("attach/RefPicker.tsx"), /own: v\.own, where: viewWhere\(v, projectName\)/);
  const { E, V, rows, answers } = await entities();
  rows.set(`sidebar_page:${SPG}`, view(1, "Release board", { id: SPG, project: OPEN, icon_custom: GITHUB }));
  const theirs = id("spg", 60), odd = id("spg", 61);
  answers[theirs] = { kind: "view", id: theirs, title: "Their board", project: OTHER, icon: "bug", icon_custom: { kind: "picture", at: AT } };
  answers[odd] = { kind: "view", id: odd, title: "Newer", icon: "bug", icon_custom: { kind: "svg" } };
  assert.equal(E.refOwn("view", SPG), null, "a hub that takes no View: none, whatever the row says");
  V.viewRefOfferedBy(() => true);
  await E.resolveIds([SPG, theirs, odd]);
  assert.deepEqual([E.refOwn("view", SPG), E.refOwn("view", theirs), E.refOwn("view", odd)], [GITHUB, { kind: "picture", at: AT }, null], "one told without its shapes is its stroke");
  assert.deepEqual([E.refSymbol("view", SPG), E.refSymbol("view", odd), E.refOwn("thread", SPG)], ["i-kanban", "i-bug", null]);
});

test("where no component draws it (a chip in painted words, a dragged chip) the icon is built as shapes, in the theme shown, and only where the hub keeps those", async () => {
  const el = (tag) => ({ tag, attrs: {}, kids: [], className: "", setAttribute(k, v) { this.attrs[k] = v; }, append(...k) { this.kids.push(...k); } });
  globalThis.document = { createElement: el, createElementNS: (_, tag) => el(tag) };
  globalThis.__vrOwn = { on: false, mode: "ink", picture: null, asked: [] };
  try {
    const [I, M, B, X, P, K, C, T] = await loadMany(["views/ViewIcon", "views/model", "settings/integrations/icons.gen", "views/brandIcons.gen", "settings/integrations/iconParse", "views/markInk", "appearance/color", "appearance/palettes"], {
      "../features": "const hasFeature = (id) => id === 'sidebar_view_badges' && globalThis.__vrOwn.on;",
      "../pictures": "const usePicture = () => () => null, pictureInMemory = () => globalThis.__vrOwn.picture, loadPicture = async (at) => (globalThis.__vrOwn.asked.push(at), null);",
      "../theme": "const mode = () => globalThis.__vrOwn.mode;",
      "../ui": "const Ic = null;",
      "../appearance/active": 'import { PILL } from "../appearance/palettes"; const palette = () => PILL, paletteKey = () => "pill", shadeFor = (m) => (m === "ink" ? "dark" : "light");',
    });
    I.seedOwnMarks({ integration: B.INTEGRATION_ICONS, extra: X.EXTRA_BRAND_ICONS, parsePluginIcon: P.parsePluginIcon, markOn: K.markOn, IconGlyph: () => null });
    const chat = { kind: "brand", brand: "whatsapp" };
    assert.equal(I.ownIconNode(chat), null, "a hub that keeps none: the caller's stroke");
    globalThis.__vrOwn.on = true;
    assert.equal(I.ownIconNode(null), null);
    assert.equal(I.ownIconNode({ kind: "brand", brand: "nobody-knows" }), null);
    const dark = I.ownIconNode(chat);
    assert.deepEqual([dark.tag, dark.attrs.class, dark.attrs["aria-hidden"], dark.kids.length], ["svg", "vw-emblem", "true", X.EXTRA_BRAND_ICONS.whatsapp.nodes.length]);
    globalThis.__vrOwn.mode = "paper";
    const light = I.ownIconNode(chat);
    const { panel, float, text } = T.PILL.light;
    const fill = (n) => n.kids[0].attrs.fill ?? n.attrs.fill;
    assert.notEqual(fill(light), fill(dark), "a step deeper on paper");
    for (const under of [panel, float, C.mix(panel, text, 0.18)]) assert.ok(C.contrast(fill(light), under) >= K.MARK_LEAST, `reads on ${under}`);
    const svg = I.ownIconNode({ kind: "svg", svg: '<svg viewBox="0 0 16 16"><rect x="1" y="1" width="14" height="14" fill="#0F766E"/></svg>' });
    assert.deepEqual([svg.attrs.viewBox, svg.kids[0].tag, svg.kids[0].attrs.fill], ["0 0 16 16", "rect", "#0F766E"]);
    assert.equal(I.ownIconNode({ kind: "svg", svg: "<svg><script>1</script></svg>" }), null, "read again against the app's own allowlist");
    assert.equal(I.ownIconNode({ kind: "picture", at: AT }), null, "a picture still on its way");
    assert.deepEqual(globalThis.__vrOwn.asked, [AT]);
    globalThis.__vrOwn.picture = "data:image/png;base64,AAAA";
    const img = I.ownIconNode({ kind: "picture", at: AT });
    assert.deepEqual([img.tag, img.className, img.src, img.alt, img.draggable], ["img", "vw-emblem vw-pic", "data:image/png;base64,AAAA", "", false]);
    assert.ok(M.ownIconOf(chat));
  } finally {
    delete globalThis.document;
  }
  // Each place that builds a chip by hand asks for it, and keeps its stroke where there is none.
  assert.match(read("attach/drag.ts"), /g\.append\(ownIconNode\(refOwn\(ref\.kind, ref\.id\)\) \?\? svg, name\)/);
  assert.match(read("attach/entityMarks.ts"), /ownIconNode\(refOwn\(kind, id\)\) \?\? icon\(refSymbol\(kind, id\)\)/);
  // And every component draws it by the one part the sidebar does.
  for (const f of ["attach/EntityChip.tsx", "attach/EntityHover.tsx", "attach/RefPicker.tsx", "thread/Composer.tsx", "thread/RichEditor.tsx"]) assert.match(read(f), /<RefIcon symbol=/, f);
  assert.match(read("attach/RefMark.tsx"), /<ViewIcon symbol=\{props\.symbol\} own=\{own\(\)\}[^>]* raised \/>/);
});

// ------------------------------------------------------------------ dragged

test("a sidebar row is dragged as what it names: a View and a Deliverable's pin by the row, a Wiki doc's pin by its doc", async () => {
  const [D, V] = await loadMany(["views/viewDrag", "attach/viewRef"], {
    "../attach/drag": "const armedDragProps = () => ({}), clearOwnDrag = () => {}, markOwnDrag = (r) => (globalThis.__vrMarked = r), pointerRefDrag = () => {}, putRef = (e, r) => (globalThis.__vrMarked = r), setDragChip = (e, r) => (globalThis.__vrChip = r);",
    "../route": "const phone = () => false;",
  });
  const row = view(1, "Release board", { deliverable: null, wiki_page: null });
  const pin = { ...row, title: "Budget.xlsx", deliverable: id("dlv", 1) };
  const doc = { ...row, title: "Runbook", wiki_page: WK };
  assert.deepEqual([D.refOfView(row), D.refOfView(pin), D.refOfView(doc)], [null, null, { kind: "wiki", id: WK, title: "Runbook" }], "an older hub takes the doc alone");
  const started = (v) => {
    const set = {};
    globalThis.document = { documentElement: { dataset: {} } };
    const e = { dataTransfer: { setData: (t, x) => (set[t] = x), effectAllowed: "" } };
    D.startViewDrag(e, v);
    const got = { set, effect: e.dataTransfer.effectAllowed, marked: globalThis.__vrMarked, chip: globalThis.__vrChip, dragging: globalThis.document.documentElement.dataset.dragging };
    delete globalThis.document;
    return got;
  };
  assert.deepEqual(started(row), { set: { [D.VIEW_DRAG]: row.id }, effect: "move", marked: null, chip: null, dragging: undefined }, "still put in order there, a reference to nothing");
  V.viewRefOfferedBy(() => true);
  assert.deepEqual(D.refOfView(row), { kind: "view", id: row.id, title: "Release board" });
  assert.deepEqual(D.refOfView(pin), { kind: "view", id: row.id, title: "Budget.xlsx" });
  assert.deepEqual(started(row), { set: { [D.VIEW_DRAG]: row.id }, effect: "all", marked: { kind: "view", id: row.id, title: "Release board" }, chip: { kind: "view", id: row.id, title: "Release board" }, dragging: "ref" });
});

/** An element as far as the title's drag needs one: its listeners, and whether it is armed. */
function stand() {
  const on = {};
  return { draggable: false, on, addEventListener: (t, f) => (on[t] ??= []).push(f), fire(type, e = {}) { const ev = { currentTarget: this, target: null, button: 0, detail: 1, preventDefault() { this.stopped = true; }, ...e }; for (const f of on[type] ?? []) f(ev); return ev; } };
}

test("the open View's name: a hub that stops taking Views between the press and the drag drags nothing; never on a phone", async () => {
  globalThis.__vrPhone = false;
  globalThis.__vrPointer = null;
  const [D, V] = await loadMany(["views/viewDrag", "attach/viewRef"], {
    "../attach/drag": `const armedDragProps = (ref) => ({ onPointerDown: (e) => (e.currentTarget.draggable = true), onPointerUp: (e) => (e.currentTarget.draggable = false), onPointerCancel: (e) => (e.currentTarget.draggable = false), onDragStart: () => globalThis.__vrDrags.push(ref()), onDragEnd: () => {} }), clearOwnDrag = () => {}, markOwnDrag = () => {}, pointerRefDrag = (el, o) => (globalThis.__vrPointer = o), putRef = () => {}, setDragChip = (e, r) => globalThis.__vrChips.push(r);`,
    "../route": "const phone = () => globalThis.__vrPhone;",
  });
  globalThis.__vrDrags = [];
  globalThis.__vrChips = [];
  let offered = true;
  V.viewRefOfferedBy(() => offered);
  const row = view(1, "Release board", { deliverable: null, wiki_page: null });
  const ref = { kind: "view", id: row.id, title: "Release board" };
  const el = stand();
  D.dragViewTitle(el, () => row);
  el.fire("pointerdown");
  assert.equal(el.draggable, true);
  el.fire("dragstart");
  assert.deepEqual([globalThis.__vrDrags, globalThis.__vrChips], [[ref], [ref]], "the reference, and its chip under the pointer");
  el.fire("pointerdown");
  offered = false;
  assert.equal(el.fire("dragstart").stopped, true, "no made-up reference to it");
  assert.deepEqual([el.draggable, globalThis.__vrDrags.length, globalThis.__vrChips.length], [false, 1, 1]);
  offered = true;
  el.fire("pointerdown");
  el.fire("pointercancel");
  assert.equal(el.draggable, false, "a press taken away arms nothing");
  assert.equal(globalThis.__vrPointer.off({ pointerType: "touch" }), false);
  globalThis.__vrPhone = true;
  el.fire("pointerdown");
  assert.deepEqual([el.draggable, globalThis.__vrPointer.ref(), globalThis.__vrPointer.off({ pointerType: "touch" })], [false, null, true]);
});

test("a dragged chip stands beside the pointer, a finger's too, and whole in the window", async () => {
  const D = await load("attach/drag", { "./entities": "const refOwn = () => null, refSymbol = () => 'i-layers', rememberTitle = () => {};", "../turns": "const turns = () => undefined;", "../views/ViewIcon": "const ownIconNode = () => null;" });
  const chip = { w: 170, h: 28 }, win = { w: 390, h: 844 };
  assert.deepEqual(D.chipAt({ x: 100, y: 200 }, chip, win), { x: 112, y: 214 });
  assert.deepEqual(D.chipAt({ x: 340, y: 400 }, chip, win), { x: 212, y: 414 }, "a long name near the right edge is never cut");
  assert.deepEqual(D.chipAt({ x: -30, y: -30 }, chip, win), { x: 8, y: 8 });
  assert.deepEqual(D.chipAt({ x: 100, y: 840 }, chip, win), { x: 112, y: 808 });
  const armed = D.armedDragProps(() => null);
  const el = { draggable: true };
  armed.onPointerCancel({ currentTarget: el });
  assert.equal(el.draggable, false);
});

test("the sidebar's row is a drag only where it has an order or a reference, and one put in order leaves no drag behind", () => {
  const slot = read("views/SidebarSlot.tsx");
  assert.match(slot, /draggable=\{order\(\)\.length > 1 \|\| refOfView\(v\(\)\) !== null \? "true" : "false"\}/);
  assert.match(slot, /onDrop=\{\(e\) => \{[^}]*put\(moving\);[^}]*endViewDrag\(\);/);
  assert.match(read("views/ViewsIndex.tsx"), /draggable=\{!phone\(\) && refOfView\(v\(\)\)/);
});

// ------------------------------------------------------------------ a read that fails, and a hub that takes none

const SOLID = pathToFileURL(resolve(here, "../node_modules/solid-js/dist/solid.js")).href;

test("a View's mark asks the hub for it once, however the read ends: one that fails never asks again by itself", async () => {
  let reads = 0;
  // Past a few reads none is ever answered, so a mark that asks for ever fails here and never hangs the run.
  globalThis.__vrRead = () => (++reads > 20 ? new Promise(() => {}) : Promise.reject(new Error("the line is down")));
  globalThis.__vrThe = () => ({ row: () => null });
  const solid = `import { createEffect, createSignal } from "${SOLID}";`;
  const [M, V, E] = await loadMany(["attach/RefMark", "attach/viewRef", "attach/entities"], {
    "solid-js": solid,
    "../ui": "const Ic = null;",
    "../views/ViewIcon": "const ViewIcon = null;",
    "../route": "const go = () => {}, onLeave = () => () => {}, place = () => ({ project: null }), taskPlace = () => null;",
    "../sync": "const read = (...a) => globalThis.__vrRead(...a), the = () => globalThis.__vrThe();",
    "./userText": "const setTitles = () => {};",
  });
  V.viewRefOfferedBy(() => true);
  const { createRoot, flush } = await import(SOLID);
  // Its drawing is not this test's (`ts.mjs` draws no component): what it asks is.
  const draw = (kind, i) => createRoot((dispose) => {
    try { M.RefMark({ kind, id: i }); } catch { /* not drawn here */ }
    return dispose;
  });
  const gone = draw("view", SPG);
  flush();
  for (let i = 0; i < 50; i++) await new Promise((r) => setTimeout(r, 0));
  assert.equal(reads, 1);
  assert.equal(E.entityOf(SPG), undefined, "a failed read says nothing of it");
  gone();
  draw("thread", THR)();
  flush();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(reads, 1, "no other kind's mark asks");
});

test("a View's chip on a hub that takes none reads no row, asks nothing and is drawn as its words; no card opens on it", async () => {
  globalThis.__vrAsked = [];
  globalThis.__vrRows = [];
  const solid = `import { createEffect, createMemo } from "${SOLID}"; const Show = null;`;
  const [C, V] = await loadMany(["attach/EntityChip", "attach/viewRef"], {
    "solid-js": solid,
    "../sync": "const status = () => null, useRow = (kind, id) => () => (globalThis.__vrRows.push(id()), null);",
    "../ui": "const Ic = null, str = (v) => (typeof v === 'string' ? v : '');",
    "./RefMark": "const RefIcon = null;",
    "./entities": "const refOwn = () => null, chipEntity = () => undefined, entityIcon = () => '', entityLeft = (id) => globalThis.__vrAsked.push(id), entityOf = () => undefined, leftUnasked = () => true, namedByRow = () => true, openEntity = () => {}, refSymbol = () => '', remoteOf = () => undefined, resolveIds = (ids) => globalThis.__vrAsked.push(...ids), sawEntity = (e) => e, titleNow = () => '', entityOfRow = () => null;",
  });
  const { createRoot, flush } = await import(SOLID);
  const draw = () => {
    createRoot(() => {
      try { C.EntityChip({ kind: "view", id: SPG, label: "Release board", sure: true }); } catch { /* not drawn here */ }
    });
    flush();
  };
  draw();
  assert.deepEqual([globalThis.__vrAsked, [...new Set(globalThis.__vrRows)]], [[], [null]]);
  V.viewRefOfferedBy(() => true);
  draw();
  assert.deepEqual([globalThis.__vrAsked, globalThis.__vrRows.includes(SPG)], [[SPG], true], "one that takes them: read and asked for");
  assert.match(read("attach/EntityChip.tsx"), /const shown = \(\) => offered\(\) && /);
  const hover = read("attach/EntityHover.tsx");
  assert.match(hover, /el\.dataset\.kind === "view" && !viewRefOffered\(\) \? null : el/);
  assert.match(hover, /<Show when=\{viewRefOffered\(\)\}>\s*<ViewCard/);
});

/** `attach/entityMarks` with the app stood in, on real signals: whether the hub offers a View is `offered`. */
async function marksWith(offered) {
  globalThis.__vrOpened = [];
  const [K, V] = await loadMany(["attach/entityMarks", "attach/viewRef"], {
    "solid-js": `import { createEffect, createMemo, createRoot, runWithOwner } from "${SOLID}";`,
    "./entities": "const entityOf = (id) => ({ id, title: 'Release board', kind: 'view' }), openEntity = (...a) => globalThis.__vrOpened.push(a), refOwn = () => null, refSymbol = () => 'i-layers', remoteOf = () => undefined, resolveIds = async () => new Map();",
    "../sync": "const status = () => null, the = () => ({ row: () => null });",
    "../route": "const go = () => {};",
    "../turns": "const turns = () => undefined;",
    "../views/ViewIcon": "const onOwnIcons = () => {}, ownIconNode = () => null;",
  });
  V.viewRefOfferedBy(offered);
  return K;
}

/** An element as far as marking reads and writes one. */
function part(tag, attrs = {}, text = "") {
  const at = { ...attrs };
  const name = (k) => `data-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
  const classes = new Set();
  let kids = [];
  return {
    tag,
    at,
    nodeType: 1,
    get textContent() { return kids.map((k) => (typeof k === "string" ? k : k.textContent)).join("") || text; },
    set textContent(t) { kids = [t]; },
    dataset: new Proxy({}, { get: (_, k) => at[name(k)], set: (_, k, v) => ((at[name(k)] = String(v)), true), deleteProperty: (_, k) => delete at[name(k)] }),
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
    getAttribute: (k) => at[k] ?? null,
    setAttribute: (k, v) => void (at[k] = String(v)),
    removeAttribute: (k) => void delete at[k],
    hasAttribute: (k) => k in at,
    append: (...k) => void kids.push(...k),
    replaceChildren: (...k) => void (kids = k),
    querySelector: (q) => kids.find((k) => typeof k !== "string" && `.${k.className}` === q) ?? null,
  };
}

test("an agent's link to a View is its words where the hub offers none, and a chip once it does; words painted before the hub said so follow", async () => {
  const { createSignal, flush } = await import(SOLID);
  const [offered, offer] = createSignal(false, { ownedWrite: true });
  const K = await marksWith(offered);
  const href = `#pill-ref:view/${SPG}`;
  const link = part("a", { href }, "the board");
  const root = part("div", {}, "See the board");
  root.querySelector = () => link;
  // Held to the selector it is found by: one left as words is found by its kept address alone.
  root.querySelectorAll = (q) => (q.includes("a[") && (link.at.href ? q.includes('a[href^="#pill-ref:"]') : q.includes("a[data-ref-off]")) ? [link] : []);
  globalThis.NodeFilter = { SHOW_TEXT: 4, FILTER_REJECT: 2, FILTER_ACCEPT: 1 };
  globalThis.document = { createElement: (t) => part(t), createElementNS: (_, t) => part(t), createTreeWalker: () => ({ nextNode: () => null }), querySelectorAll: () => [root] };
  try {
    const words = () => [link.textContent, link.at.href, link.at.role, link.at["data-entity"], link.classList.contains("ech")];
    K.markEntities(root);
    flush();
    assert.deepEqual(words(), ["the board", undefined, undefined, undefined, false], "its own words: no chip, and no link to press");
    K.markEntities(root);
    assert.deepEqual(words(), ["the board", undefined, undefined, undefined, false], "marked again, the same");
    offer(true);
    flush();
    assert.deepEqual(words(), ["Release board", href, "button", SPG, true], "the hub's welcome in: the chip, with its live title");
    assert.equal("data-ref-off" in link.at, false);
    offer(false);
    flush();
    assert.deepEqual(words(), ["Release board", undefined, undefined, undefined, false], "taken back: words again");
  } finally {
    delete globalThis.document;
    delete globalThis.NodeFilter;
  }
});

test("a View known before the hub stopped offering it: a press opens nothing and asks nothing, and its icon is no longer told", async () => {
  const { E, V, rows, reads, gone, answers } = await entities();
  let offered = true;
  V.viewRefOfferedBy(() => offered);
  const theirs = id("spg", 60);
  rows.set(`sidebar_page:${SPG}`, view(1, "Release board", { id: SPG, project: OPEN, icon_custom: { kind: "brand", brand: "github" } }));
  answers[theirs] = { kind: "view", id: theirs, title: "Their board", project: OTHER, slug: "theirs", icon: "bug", icon_custom: { kind: "brand", brand: "github" } };
  E.sawEntity((await E.resolveIds([SPG, theirs])).get(SPG));
  await E.openEntity("view", theirs);
  assert.deepEqual([gone.length, E.refSymbol("view", theirs), E.refOwn("view", SPG)?.brand], [1, "i-bug", "github"]);
  offered = false;
  const asked = reads.length;
  for (const v of [SPG, theirs, id("spg", 61)]) {
    await E.openEntity("view", v);
    assert.deepEqual([E.refSymbol("view", v), E.refOwn("view", v)], ["i-layers", null]);
  }
  assert.deepEqual([gone.length, reads.length], [1, asked]);
  await E.openEntity("thread", THR);
  assert.equal(gone.length, 2, "any other kind opens as ever");
});

test("a View listed with a message, an answer's comment or a note is drawn by its name alone where the hub offers none", () => {
  for (const [f, words] of [["attach/Sent.tsx", /<Show when=\{kind\(\) !== "view" \|\| viewRefOffered\(\)\} fallback=\{<li class="acp">\{props\.r\.title\}<\/li>\}>/], ["asks/NoteAttach.tsx", /<Show when=\{r\(\)\.kind !== "view" \|\| viewRefOffered\(\)\} fallback=\{<span class="akfu-nm">\{refTitle\(r\(\)\)\}<\/span>\}>/], ["deliverables/notes/NoteAttach.tsx", /<Show when=\{r\(\)\.kind !== "view" \|\| viewRefOffered\(\)\} fallback=\{<li class="dlv-att-said">\{refTitle\(r\(\)\)\}<\/li>\}>/]]) assert.match(read(f), words, f);
});

test("a painted View's icon is drawn again for the hub's word on icons, never for whatever else its status says", async () => {
  const { createRoot, createSignal, flush } = await import(SOLID);
  const [status, post] = createSignal({ badges: false, seq: 0 }, { ownedWrite: true });
  globalThis.__vrStatus = status;
  const I = await load("views/ViewIcon", {
    "solid-js": `import { createEffect, createMemo, createRoot, createSignal, runWithOwner } from "${SOLID}"; const Show = null;`,
    "../features": "const hasFeature = () => globalThis.__vrStatus().badges;",
    "../pictures": "const usePicture = () => () => null, pictureInMemory = () => null, loadPicture = async () => null;",
    "../theme": "const mode = () => 'ink';",
    "../ui": "const Ic = null;",
    "../appearance/active": "const palette = () => ({}), paletteKey = () => 'pill', shadeFor = () => 'dark';",
  });
  let drawn = 0;
  // Asked for by words that then leave the page: the watch is not theirs, and stays.
  createRoot((dispose) => {
    I.onOwnIcons(() => drawn++);
    flush();
    dispose();
  });
  for (let seq = 1; seq <= 5; seq++) {
    post({ badges: false, seq });
    flush();
  }
  assert.equal(drawn, 0, "five posts that say nothing of icons");
  post({ badges: true, seq: 6 });
  flush();
  assert.equal(drawn, 1, "the hub says it keeps them");
  post({ badges: true, seq: 7 });
  flush();
  assert.equal(drawn, 1);
});

// ------------------------------------------------------------------ a comment's and a note's

const TASK = { kind: "item", id: id("itm", 1), title: "Ship it" };
const BOARD = { kind: "view", id: SPG, title: "Release board" };

test("a View on an answer's or a dismissal's comment goes to a hub that takes none by its ID in the words, never as a reference", async () => {
  const [W, D, V] = await loadMany(["asks/noteWords", "asks/dismissNote", "attach/viewRef"], { "./held": "const heldNow = () => ({}), hold = () => {}, release = () => {};" });
  const held = { note: "Look at this", noteRefs: [TASK, BOARD] };
  const rows = () => (D.carriedRow(held).note_refs ?? []).map((r) => r.id);
  assert.deepEqual([W.noteCarried(held).note_refs, rows()], [[{ kind: "item", id: TASK.id }], [TASK.id]]);
  assert.equal(W.noteSaid(held.note, held), `Look at this\n${SPG}`);
  assert.equal(W.noteSaid(undefined, { noteRefs: [BOARD] }), SPG, "alone, it is the whole note");
  assert.equal(W.noteSaid(`See ${SPG}`, held), `See ${SPG}`, "said once");
  assert.deepEqual([W.noteCarried({ noteRefs: [BOARD] }), D.carriedRow({ noteRefs: [BOARD] })], [{}, {}]);
  assert.equal(W.refRefused(BOARD, THR), "Views can't go on this comment.");
  V.viewRefOfferedBy(() => true);
  assert.deepEqual([W.noteCarried(held).note_refs.map((r) => r.id), rows()], [[TASK.id, SPG], [TASK.id, SPG]]);
  assert.deepEqual([W.noteSaid(held.note, held), W.refRefused(BOARD, THR)], ["Look at this", ""]);
  // Each way a comment goes says it so: an answer, a draft's Send, a dismissal.
  assert.match(read("asks/answerSend.ts"), /noteSaid\(String\(value\.text \?\? ""\), kept\)[\s\S]{0,60}noteSaid\(note, kept\)/);
  assert.match(read("asks/Draft.tsx"), /noteSaid\(noteWith\(\{ kind: "yes" \}/);
  assert.match(read("asks/DismissAsk.tsx"), /noteToSend\(noteSaid\(held\.note, held\)\)/);
});

test("a View on a deliverable's note goes to a hub that takes none by its ID in the words", async () => {
  const [N, V] = await loadMany(["deliverables/notes/noteAttach", "attach/viewRef"]);
  const held = { files: [{ id: "att_1", name: "a.png", media_type: "image/png", size: 1 }], refs: [TASK, BOARD] };
  assert.deepEqual(N.carriedFrom(held), { files: ["att_1"], refs: [{ kind: "item", id: TASK.id }] });
  assert.deepEqual(N.noteToSend("Move this", held), { body: `Move this\n${SPG}`, held: { files: held.files, refs: [TASK] } });
  assert.equal(N.noteRefRefused(BOARD, THR), "Views can't go on this note.");
  V.viewRefOfferedBy(() => true);
  assert.deepEqual(N.carriedFrom(held).refs.map((r) => r.id), [TASK.id, SPG]);
  assert.deepEqual([N.noteToSend("Move this", held), N.noteRefRefused(BOARD, THR)], [{ body: "Move this", held: { files: held.files, refs: [TASK, BOARD] } }, ""]);
});

test("a queued reply with a View goes the same way, and leaves the queue once, whatever hub answers it", async () => {
  const [Q, V] = await loadMany(["deliverables/replyQueue", "attach/viewRef"]);
  const DEL = id("dlv", 1);
  let offered = false;
  V.viewRefOfferedBy(() => offered);
  const queue = (note, body) => Q.queueReply(DEL, note, body, false, false, { files: [], stored: [], refs: [TASK, BOARD] });
  queue("dnt_1", "Done");
  queue("dnt_2", "");
  assert.deepEqual(Q.batchReplies(DEL), [
    { note: "dnt_1", body: `Done\n${SPG}`, refs: [{ kind: "item", id: TASK.id }] },
    { note: "dnt_2", body: SPG, refs: [{ kind: "item", id: TASK.id }] },
  ]);
  // The hub's word changes while the batch is on its way: taken all the same, each leaves, and is never sent twice.
  const going = Q.takeBatchReplies(DEL);
  offered = true;
  going.done(true);
  assert.deepEqual([Q.batchReplies(DEL), Q.queuedReplies(DEL).size], [[], 0]);
  queue("dnt_3", "Again");
  assert.deepEqual(Q.batchReplies(DEL)[0].refs.map((r) => r.id), [TASK.id, SPG]);
  // Written again meanwhile, the newer one stays.
  const second = Q.takeBatchReplies(DEL);
  queue("dnt_3", "Again, better");
  second.done(true);
  assert.equal(Q.queuedReplies(DEL).get("dnt_3"), "Again, better");
});

test("a hub that starts to take Views while a list is open has it read them before it is ready", () => {
  assert.match(read("attach/RefPicker.tsx"), /if \(offered !== withViews\) \[withViews, latched\] = \[offered, false\];/);
  assert.match(read("thread/Composer.tsx"), /if \(views !== readWithViews\) \[readWithViews, readLatched\] = \[views, false\];/);
});
