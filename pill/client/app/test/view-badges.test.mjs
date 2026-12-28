// Views' status badges and icons of their own (`feat:sidebar_view_badges`), as rules: what a row keeps and what is
// drawn of it, what Rename sends, which brands there are, that a mark is never set as HTML, that every surface asks the
// hub first, and that `pill.badge` sends only what changes and only as the View itself.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadMany } from "./ts.mjs";
import { asEnglish } from "./i18n-english.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (rel) => asEnglish(readFileSync(resolve(HERE, rel), "utf8"), { tr: "" });
const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1");

const [M, B, X, I, P, K, C, T] = await loadMany(["views/model", "views/brands", "views/brandIcons.gen", "settings/integrations/icons.gen", "settings/integrations/iconParse", "views/markInk", "appearance/color", "appearance/palettes"]);
// Before any test is declared, so one that cannot load fails the file rather than leaving its tests out.
const [H] = await loadMany(["views/viewHost"], {
  "../sync": "const read = async () => null, send = () => ({ answer: Promise.resolve({ ok: true }) }), the = () => ({});",
  "../kit/Toast": "const toast = () => {};",
});
const row = (more = {}) => M.viewOf({ id: "spg_1", slug: "prs", title: "Open PRs", icon: "git-pull-request", rank: "a", status: "pinned", version: 1, ...more });

test("a row's badge is a count, an icon or both; nothing to say is no badge, and a pin has none", () => {
  assert.deepEqual(row({ badge: { tone: "attention", count: 4, icon: "inbox", label: "To decide" } }).badge, { tone: "attention", count: 4, icon: "inbox", label: "To decide" });
  assert.deepEqual(row({ badge: { count: 4 } }).badge, { tone: "attention", count: 4 }, "attention unless it says");
  assert.deepEqual(row({ badge: { tone: "neutral", count: 12, icon: "inbox" } }).badge, { tone: "neutral", count: 12 }, "a quiet total has no icon");
  for (const none of [undefined, null, "4", {}, { count: 0 }, { count: -1 }, { count: "4" }, { icon: "rocket" }, { tone: "neutral", icon: "inbox" }]) assert.equal(row({ badge: none }).badge, null, JSON.stringify(none));
  for (const pin of [{ deliverable: "del_1" }, { wiki_page: "wk_1" }]) assert.equal(row({ badge: { count: 4 }, ...pin }).badge, null);
});

test("a count is drawn 1 to 99, then 99+, and a screen reader hears what it counts", () => {
  assert.deepEqual([1, 99, 100, 999999].map((count) => M.badgeCount({ tone: "attention", count })), ["1", "99", "99+", "99+"]);
  assert.equal(M.badgeCount({ tone: "attention", icon: "inbox" }), "");
  assert.equal(M.badgeWords({ tone: "attention", count: 4, label: "Pull requests to decide" }), "Pull requests to decide");
  assert.equal(M.badgeWords({ tone: "attention", count: 4 }), "", "the digits are read as they are");
  assert.equal(M.badgeWords({ tone: "attention", icon: "git-pull-request" }), "Git pull request", "an icon alone is never silent");
});

test("a row's own icon is a brand, a picture or an SVG, its stroke kept beside it", () => {
  const at = `sha256:${"a".repeat(64)}`;
  assert.deepEqual(row({ icon_custom: { kind: "brand", brand: "github" } }).own, { kind: "brand", brand: "github" });
  assert.deepEqual(row({ icon_custom: { kind: "picture", at } }).own, { kind: "picture", at });
  assert.deepEqual(row({ icon_custom: { kind: "svg", svg: "<svg/>" } }).own, { kind: "svg", svg: "<svg/>" });
  assert.equal(row({ icon_custom: { kind: "brand", brand: "github" } }).icon, "git-pull-request");
  for (const none of [undefined, null, {}, { kind: "brand" }, { kind: "emoji", emoji: "x" }]) assert.equal(row({ icon_custom: none }).own, null, JSON.stringify(none));
});

test("Rename sends an icon of the View's own only when it changed, and `none` when it is let go", () => {
  const github = { kind: "brand", brand: "github" };
  assert.equal(M.ownIconChange(null, null), null);
  assert.equal(M.ownIconChange(github, { ...github }), null);
  assert.deepEqual(M.ownIconChange(null, github), github);
  assert.deepEqual(M.ownIconChange(github, null), { kind: "none" });
});

test("the brands: every integration's mark and the extras, each once, named, and none under two slugs of one name", () => {
  const extras = Object.keys(X.EXTRA_BRAND_ICONS);
  assert.deepEqual(extras, readdirSync(resolve(HERE, "../brand-icons")).map((f) => f.replace(/\.svg$/, "")).sort(), "brandIcons.gen.ts is brand-icons/");
  assert.deepEqual(Object.keys(B.EXTRA_BRAND_NAMES).sort(), extras, "each extra has its name");
  // The hub takes exactly these too.
  const rust = /pub const PAGE_ICON_BRAND_EXTRAS: &\[&str\] = &\[([^\]]*)\]/.exec(read("../../../crates/proto/src/page_icon.rs"))[1];
  assert.deepEqual([...rust.matchAll(/"([^"]+)"/g)].map((m) => m[1]), extras);
  for (const slug of extras) assert.ok(!Object.hasOwn(I.INTEGRATION_ICONS, slug), `${slug} has one mark`);
  const all = B.brands();
  assert.equal(new Set(all.map((b) => b.name.toLowerCase())).size, all.length, "no name twice");
  assert.ok(all.length > 240);
  for (const [typed, first] of [["git", "github"], ["GitHub", "github"], ["x", "x"], ["linke", "linkedin"], ["postgres", "postgres"], ["kube", "kubernetes"]]) {
    assert.ok(B.brandsFor(typed).some((b) => b.slug === first), `${typed} finds ${first}`);
  }
  assert.equal(B.brandsFor("x")[0].slug, "x", "the one named so comes first");
  assert.deepEqual(B.brandsFor("no such brand"), []);
  assert.equal(B.brandsFor("  ").length, all.length);
});

test("each extra mark passes the allowlist an SVG of the member's is held to", () => {
  for (const f of readdirSync(resolve(HERE, "../brand-icons"))) assert.ok(P.parsePluginIcon(read(`../brand-icons/${f}`)), f);
});

test("a View's icon is drawn as shapes or an image, never as HTML, and only where the hub says so", () => {
  const icon = code(read("../src/views/ViewIcon.tsx"));
  for (const file of ["ViewIcon", "IconChoice", "SidebarSlot", "RenameSheet"]) assert.doesNotMatch(code(read(`../src/views/${file}.tsx`)), /innerHTML|insertAdjacentHTML|outerHTML|dangerously|data:image\/svg/, file);
  assert.match(icon, /own = createMemo\(\(\) => \(viewBadges\(\) \? /, "no icon of its own on a hub that keeps none");
  assert.match(icon, /<Show when=\{viewBadges\(\) \? props\.badge : null\}>/, "nor a badge");
  assert.match(icon, /draggable="false"/);
  // Every place a View is named draws its own icon; a badge is its row's in the sidebar and in All views alone.
  for (const [file, n] of [["SidebarSlot", 1], ["ViewsIndex", 1], ["ViewScreen", 1], ["ViewSwitcher", 1], ["DraftViewCard", 2]]) assert.equal(code(read(`../src/views/${file}.tsx`)).match(/\bown=\{/g)?.length, n, file);
  const badged = readdirSync(resolve(HERE, "../src"), { recursive: true }).filter((f) => /\.tsx$/.test(f) && /<ViewBadge\b/.test(code(read(`../src/${f}`))));
  assert.deepEqual(badged.sort(), ["views/SidebarSlot.tsx", "views/ViewsIndex.tsx"]);
  // Nothing is summed onto All views (N).
  assert.doesNotMatch(code(read("../src/views/SidebarSlot.tsx")), /reduce\(|badge.*slot\(\)\.all/);
});

// ------------------------------------------------------------------------------------------------- pill.badge

/**
 * `pill.badge` of one View on a hub of its own: what it sent through its bridge, and its row as this app has it. `land`
 * brings a change to the row, as the hub's feed does; `hold` keeps each call from answering until it is let go.
 */
function badges({ offered = true, refuse = null, badge = null, hold = false } = {}) {
  const sent = [];
  const held = [];
  const at = { row: { badge, rev: 10 }, rev: 10, offered, refuse, hold };
  const call = async (tool, args) => {
    sent.push([tool, args]);
    if (at.hold) await new Promise((go) => held.push(go));
    if (at.refuse) throw new Error(at.refuse);
    return { output: {}, revision: ++at.rev };
  };
  const host = H.badgeHost({ offered: () => at.offered, now: () => at.row }, call);
  const land = (is, rev = ++at.rev) => (at.row = { badge: is, rev });
  const letGo = async () => {
    held.shift()?.();
    await new Promise((r) => setTimeout(r, 0));
  };
  return { sent, at, land, letGo, badge: () => host(), counts: () => sent.map(([, a]) => a.badge?.count ?? 0) };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test("pill.badge goes through the View's own bridge, naming no View", async () => {
  const w = badges();
  await w.badge().set({ count: 4, label: "To decide" });
  assert.deepEqual(w.sent, [["sidebar_page.badge_set", { badge: { count: 4, label: "To decide" } }]]);
  w.land({ tone: "attention", count: 4, label: "To decide" }, w.at.rev);
  await w.badge().clear();
  assert.deepEqual(w.sent[1], ["sidebar_page.badge_set", {}]);
});

test("a badge that says what the row says already is not sent, however often it is set", async () => {
  const w = badges();
  await w.badge().clear();
  await w.badge().set({ count: 0 });
  assert.deepEqual(w.sent, [], "nothing there, nothing to clear");
  w.land({ tone: "attention", count: 4 });
  for (let i = 0; i < 5; i++) await w.badge().set({ count: 4, tone: "attention" });
  assert.deepEqual(w.sent, []);
  await w.badge().set({ count: 3 });
  await w.badge().set({ count: 3 });
  assert.equal(w.sent.length, 1);
});

test("a second change made before the first is back on the row is never taken for the row's", async () => {
  const w = badges({ badge: { tone: "attention", count: 2 } });
  await w.badge().set({ count: 3 });
  // The row still says 2 here: back to 2 is a change from the 3 just sent.
  await w.badge().set({ count: 2 });
  assert.deepEqual(w.counts(), [3, 2]);
  // The row moved by something else first (a rename), its badge the old one still: what was sent stands.
  const behind = badges({ badge: { tone: "attention", count: 5 } });
  behind.at.rev = 20;
  await behind.badge().set({ count: 4 });
  behind.land({ tone: "attention", count: 5 }, 15);
  await behind.badge().set({ count: 5 });
  assert.deepEqual(behind.counts(), [4, 5]);
});

test("a row changed there and back by others since is told by its revision, so the badge is sent again (5, 4, 5)", async () => {
  const w = badges({ badge: { tone: "attention", count: 5 } });
  await w.badge().set({ count: 4 });
  w.land({ tone: "attention", count: 4 }, w.at.rev);
  // The routine beside it puts 5 back: the same words the row had before the View's 4.
  w.land({ tone: "attention", count: 5 });
  await w.badge().set({ count: 4 });
  assert.deepEqual(w.counts(), [4, 4]);
  // Said by the row now: a poll that says it again sends nothing.
  w.land({ tone: "attention", count: 4 }, w.at.rev);
  for (let i = 0; i < 5; i++) await w.badge().set({ count: 4 });
  assert.equal(w.sent.length, 2);
});

test("badges go one at a time, the newest last: quick changes never land out of order, nor each take a call", async () => {
  const w = badges({ badge: { tone: "attention", count: 5 }, hold: true });
  const first = w.badge().set({ count: 4 });
  await tick();
  assert.deepEqual(w.counts(), [4]);
  // While it is under way: 3, then 2, then 1. None goes yet, and only the newest will.
  const rest = [3, 2, 1].map((count) => w.badge().set({ count }));
  await tick();
  assert.deepEqual(w.counts(), [4], "one at a time");
  await w.letGo();
  await first;
  assert.deepEqual(w.counts(), [4, 1], "the newest alone");
  await w.letGo();
  assert.deepEqual(await Promise.all(rest), [null, null, null], "each hears of the one that went");
  // Set back to what the last call said while nothing waits: nothing to send.
  await w.badge().set({ count: 1 });
  assert.equal(w.sent.length, 2);
});

test("a refused badge is told to the View and sent again next time; a hub that keeps none is told so by the bridge", async () => {
  const w = badges({ refuse: "this workspace asks the member before commands", badge: { tone: "attention", count: 2 } });
  await assert.rejects(w.badge().set({ count: 1 }), /asks the member/);
  w.at.refuse = null;
  // Whether a failed one landed is not known, so what the row says is not taken for it.
  await w.badge().set({ count: 2 });
  assert.deepEqual(w.counts(), [1, 2]);
  // One refused never holds up the next.
  w.at.refuse = "no";
  const both = [w.badge().set({ count: 7 }).catch((e) => e.message), tick().then(() => ((w.at.refuse = null), w.badge().set({ count: 8 })))];
  assert.deepEqual(await Promise.all(both), ["no", null]);
  assert.equal(w.counts().at(-1), 8);
  w.at.offered = false;
  assert.equal(w.badge(), undefined, "the bridge answers `unsupported`");
});

// ------------------------------------------------------------------------------------------------- a mark on the page

const MARKS = { ...I.INTEGRATION_ICONS, ...X.EXTRA_BRAND_ICONS };
/** Every paint a mark is drawn with that is a colour of its own, a wash left out; `text` where it wears the text's. */
const paintsOf = (def) => def.nodes.flatMap(([, own]) => { const a = { ...def.attrs, ...own }; return [[a.fill, a["fill-opacity"]], [a.stroke, a["stroke-opacity"]]].filter(([c, wash]) => c && c !== "none" && !(Number(wash) < 0.5)).map(([c]) => (c === "currentColor" ? "text" : c)); });
const whole = (c) => (c.length === 4 ? `#${[...c.slice(1)].map((x) => x + x).join("")}` : c);
const stands = (def, grounds) => paintsOf(def).some((c) => c === "text" || grounds.every((g) => C.contrast(whole(c), g) >= K.MARK_LEAST));

test("every brand's mark stands off the page and a step up from it, 3:1 at least, in every theme, Dark and Light", () => {
  for (const p of T.PALETTES) for (const shade of ["dark", "light"]) {
    const { ground, panel, float, float_step, text } = p[shade];
    // Where a View's row stands, and where a reference to one does (a chip, its card, a list that floats, a dragged chip).
    for (const grounds of [[ground, panel], [ground, panel, float, float_step, C.mix(panel, text, 0.18)]]) {
      const lost = Object.entries(MARKS).filter(([, def]) => !stands(K.markOn(def, grounds), grounds)).map(([slug]) => slug);
      assert.deepEqual(lost, [], `${p.id} ${shade} on ${grounds.length}`);
    }
  }
});

test("a mark that reads is its brand's own to the letter; one that does not moves in lightness alone, its colours together", () => {
  const { dark, light } = T.PILL;
  const [ink, paper] = [[dark.ground, dark.panel], [light.ground, light.panel]];
  for (const slug of ["github", "x", "linear", "slack", "stripe", "figma", "youtube", "discord"]) for (const on of [ink, paper]) assert.equal(K.markOn(MARKS[slug], on), MARKS[slug], slug);
  const green = MARKS.whatsapp.nodes[0][1].fill;
  assert.equal(K.markOn(MARKS.whatsapp, ink), MARKS.whatsapp, "as it is on Dark");
  assert.ok(C.contrast(green, paper[1]) < 2, "lost on paper as its brand has it");
  const deeper = K.markOn(MARKS.whatsapp, paper);
  const [was, now] = [green, deeper.nodes[0][1].fill].map(C.oklch);
  assert.ok(now[0] < was[0] && Math.abs(now[2] - was[2]) < 1, `one hue: ${was} ${now}`);
  assert.equal(deeper.nodes[0][1].d, MARKS.whatsapp.nodes[0][1].d);
  assert.equal(K.markOn(MARKS.whatsapp, paper), deeper, "worked out once");
  // Two oranges keep the step between them; white cut out of a mark stays white, and `none` stays none.
  const [a, b] = MARKS.cloudflare.nodes.map(([, x]) => C.oklch(x.fill)[0]);
  const [a2, b2] = K.markOn(MARKS.cloudflare, paper).nodes.map(([, x]) => C.oklch(x.fill)[0]);
  assert.ok(a2 < a && Math.abs(b - a - (b2 - a2)) < 0.01);
  const cut = { attrs: { fill: "none" }, nodes: [["circle", { fill: "#3FCF8E", r: "9" }], ["path", { stroke: "#FFF", d: "M0 0h1" }]] };
  const kept = K.markOn(cut, paper);
  assert.notEqual(kept.nodes[0][1].fill, "#3FCF8E");
  assert.equal(C.luminance(kept.nodes[1][1].stroke), 1);
  assert.equal(kept.attrs.fill, "none");
  // The text's own colour is the page's to say, and a View's own SVG is its member's: neither is ever moved.
  assert.equal(K.markOn({ attrs: {}, nodes: [["path", { fill: "currentColor", d: "M0 0h1" }], ["path", { fill: "#FFCC00", d: "M0 0h1" }]] }, paper).nodes[1][1].fill, "#FFCC00");
  assert.match(code(read("../src/views/ViewIcon.tsx")), /return raised \? \[ground, panel, float, float_step, mix\(panel, text, 0\.18\)\] : \[ground, panel\];[\s\S]*if \(o\.kind === "svg"\) return loaded\.parsePluginIcon\(o\.svg\);[\s\S]*return brand && loaded\.markOn\(brand, groundsNow\(raised\)\);/);
});

// ------------------------------------------------------------------------------------------------- an SVG of one's own

test("a transform is read in one pass: a long one that is wrong at its end is refused at once, as a number no hub reads is", () => {
  const icon = (transform) => P.parsePluginIcon(`<svg><path transform="${transform}" d="M0 0h1"/></svg>`);
  for (const fine of ["rotate(45)", "translate(1,2) scale(-1 1)", "matrix(1 0 0 1 0 0)", " rotate( 4 5 6 ) ", "scale(.5)", "scale(1.)rotate(-.5)"]) assert.ok(icon(fine), fine);
  for (const not of ["skewX(1)", "rotate()", "rotate(1", "rotate(a)", "matrix(1 2 3 4 5 6 7)", "rotate(1),scale(2)", "rotate(,1)", "rotate(1,)", "rotate(1)x", "rotate(.)", "rotate(-)", "rotate(1.2.3)", "scale(1e3)", "rotate(1)rotate", "rotate(1\u00a02)"]) assert.equal(icon(not), null, not);
  const before = performance.now();
  for (const long of [`${"rotate(1 1 1 1 1 1)".repeat(400)}x`, `rotate(${"1".repeat(7000)}x)`, `rotate(${"1 ".repeat(3500)}`, `${" ".repeat(7000)}x`]) assert.equal(icon(long), null);
  assert.ok(performance.now() - before < 500, "refused at once");
});

test("a View's own SVG is held to the size the hub keeps it at, its groups written on each shape", () => {
  const nested = `<svg viewBox="0 0 24 24">${'<g transform="scale(1)">'.repeat(60)}${'<path d="M0 0"/>'.repeat(20)}${"</g>".repeat(60)}</svg>`;
  const def = P.parsePluginIcon(nested);
  assert.ok(nested.length < P.PLUGIN_ICON_MOST && def, "small as it is sent, and read");
  assert.ok(P.pluginIconSvg(def).length >= P.PLUGIN_ICON_MOST, "too long as the hub would keep it");
  // Written as the hub writes it (`page_icon.rs`'s own test), and read again as itself.
  const sent = `<?xml version="1.0"?>\n<!-- drawn by hand -->\n<svg xmlns='http://www.w3.org/2000/svg' width="16px" height="16" id="a" data-name="Layer 1" fill="None">\n<title>A mark</title>\n<g stroke="currentcolor" transform="translate(1 2)"><g transform="scale(.5)" class="x"><path d="M0 0h4"></path></g><circle cx="4" cy="4" r="1.5" fill="transparent"/></g></svg>\n`;
  const kept = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none"><path stroke="currentColor" transform="translate(1 2) scale(.5)" d="M0 0h4"/><circle stroke="currentColor" transform="translate(1 2)" cx="4" cy="4" r="1.5" fill="none"/></svg>';
  assert.equal(P.pluginIconSvg(P.parsePluginIcon(sent)), kept);
  assert.equal(P.pluginIconSvg(P.parsePluginIcon(kept)), kept);
  // The picker offers that text and no other, so what is drawn as saved is what the hub keeps.
  assert.match(code(read("../src/views/IconChoice.tsx")), /const svg = pluginIconSvg\(def\);[\s\S]*svg\.length >= PLUGIN_ICON_MOST \? refuse\(tooLong\(\)\) : props\.onOwn\(\{ kind: "svg", svg \}\)/);
});

test("a View's icon has a class of its own: nothing else is drawn with it, so its square is never another thing's", () => {
  const src = fileURLToPath(new URL("../src/", import.meta.url));
  const files = readdirSync(src, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && /\.tsx$/.test(e.name)).map((e) => join(e.parentPath, e.name));
  assert.deepEqual(files.filter((f) => /\bvw-emblem\b/.test(asEnglish(readFileSync(f, "utf8"), { tr: "" }))).map((f) => relative(src, f)), [join("views", "ViewIcon.tsx")]);
  // `.vw-mk` is the name of a field in what a View asks to change (`HostOverlays`): its ink alone, never a size.
  const css = readFileSync(join(src, "design/views.css"), "utf8");
  assert.deepEqual([...css.matchAll(/\.vw-mk\s*\{([^}]*)\}/g)].map(([, b]) => b.trim()), ["color: var(--u-text-2);"]);
});
