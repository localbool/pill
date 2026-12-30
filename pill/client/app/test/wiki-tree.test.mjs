// A wiki's tree and its editor, without a page (Spec Wiki S4): folders nested to the deepest a slug goes, names with
// dots kept as written, each folder's page count and whether a page in it wants a look, a folder's overview page, the
// crumbs above a page or folder, the folders the member closed kept on the device (and forgiven a store that throws),
// a move checked before it is sent and its answer read (moved, or sent to Needs You), and the Markdown the editor puts
// in where the caret is: a picture of the wiki's own, a link, a callout, a palette, a gallery, each drawn as written.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";
import { hubHidden } from "./hub-hidden.mjs";
import { asEnglish } from "./i18n-english.mjs";

const W = await load("wiki/words");
const E = await load("wiki/editing");
const S = await load("md/split");
const B = await load("wiki/brand");
const R = await load("md/imageRef");
const L = await load("wiki/wikiLinks");
const P = await load("attach/pastedFiles");

const WAS = "was_01J8ZZZZZZZZZZZZZZZZZZZZZZ";
const WAS2 = "was_01J9AAAAAAAAAAAAAAAAAAAAAA";
const page = (slug, extra = {}) => ({ id: `wk_${slug}`, slug, title: slug.split("/").pop(), ...extra });
const DAY = 24 * 60 * 60 * 1000;
const NOW = 100 * DAY;
const fresh = { verified_at: NOW };

// ------------------------------------------------------------------ the tree

const DEEP = "a1/b2/c3/d4/e5/page";
const PAGES = [
  page("rules", fresh),
  page("app.example/spec/hosting", fresh),
  page("app.example/spec/index", fresh),
  page("app.example/spec/api.v2", { needs_review: true }),
  page("app.example/spec", fresh),
  page("marketing/brand/palette", { stale_reason: "Old colours" }),
  page("marketing/brand/archived", { archived: true, stale_reason: "gone" }),
  page(DEEP, fresh),
  page("a1/b2/c3/d4/e5/other", fresh),
  page("top", fresh),
];

test("tree: six parts deep, dot-bearing folders kept as written, nothing cut short", () => {
  assert.equal(W.SLUG_DEPTH, 6);
  assert.equal(W.SLUG.test(DEEP), true);
  assert.equal(W.SLUG.test(`${DEEP}/more`), false, "a seventh part");
  assert.equal(W.slugProblem("x", "a1/b2/c3/d4/e5/f6"), "At most 5 folders deep");
  assert.equal(W.slugProblem("e5/page", "a1/b2/c3/d4"), "", "a slug typed with its own folder");
  const t = W.topicTree(PAGES);
  assert.equal(t.rules.slug, "rules");
  assert.deepEqual(
    t.folders.map((f) => [f.path, f.name]),
    [
      ["playbooks", "Playbooks"],
      ["a1", "A1"],
      ["app.example", "app.example"],
      ["marketing", "Marketing"],
    ],
  );
  let f = t.folders.find((x) => x.path === "a1");
  const seen = [];
  while (f) {
    seen.push(f.path);
    f = f.folders[0];
  }
  assert.deepEqual(seen, ["a1", "a1/b2", "a1/b2/c3", "a1/b2/c3/d4", "a1/b2/c3/d4/e5"]);
  assert.deepEqual(W.folderAt(t, "a1/b2/c3/d4/e5").pages.map((p) => p.slug).sort(), ["a1/b2/c3/d4/e5/other", DEEP]);
  assert.deepEqual(W.folderAt(t, "app.example/spec").pages.map((p) => p.slug).sort(), ["app.example/spec/api.v2", "app.example/spec/hosting", "app.example/spec/index"]);
  // A page at a folder's own path sits in the folder above it.
  assert.deepEqual(W.folderAt(t, "app.example").pages.map((p) => p.slug), ["app.example/spec"]);
  assert.equal(W.folderAt(t, "app.example/nope"), null);
  assert.equal(W.folderAt(t, "app"), null, "a prefix of a dotted name is no folder");
  // The top: its folders, Rules and its own pages.
  const top = W.folderAt(t, "");
  assert.deepEqual(top.pages.map((p) => p.slug), ["rules", "top"]);
  assert.equal(W.folderName("app.example"), "app.example");
  assert.equal(W.folderName("v1.2"), "v1.2");
  assert.equal(W.folderName("release-notes"), "Release notes");
  // The pages at the top first, Rules first, then each sub-wiki (UNIFIED_SPEC 7.9, "List order"; A19 point 14); a
  // sub-wiki's overview page is no row.
  assert.deepEqual(W.treeOrder(t).map((p) => p.slug).slice(0, 3), ["rules", "top", "a1/b2/c3/d4/e5/other"]);
  assert.equal(W.treeOrder(t).some((p) => p.slug === "app.example/spec/index"), false);
});

test("tree: each folder counts every page under it, its overview page left out (A5), and marks one that wants a look, never an archived one", () => {
  const t = W.topicTree(PAGES);
  const facts = W.folderFacts(t, (p) => W.wantsLook(W.freshness(p, NOW)));
  assert.deepEqual(facts.get("app.example"), { pages: 3, folders: 1, look: true }, "the needs-review page two folders down");
  assert.deepEqual(facts.get("app.example/spec"), { pages: 2, folders: 0, look: true }, "its index page is not counted");
  // The archived page is counted (it is listed when archived pages are shown) but wants no look.
  assert.deepEqual(facts.get("marketing/brand"), { pages: 2, folders: 0, look: true });
  const onlyArchived = W.topicTree([page("old/thing", { archived: true, stale_reason: "x" })], false);
  assert.deepEqual(W.folderFacts(onlyArchived, (p) => W.wantsLook(W.freshness(p, NOW))).get("old"), { pages: 1, folders: 0, look: false });
  assert.deepEqual(facts.get("a1"), { pages: 2, folders: 1, look: false });
  assert.deepEqual(facts.get("a1/b2/c3/d4/e5"), { pages: 2, folders: 0, look: false });
  assert.deepEqual(facts.get("playbooks"), { pages: 0, folders: 0, look: false });
  // Aging is no mark: only stale and needs review are.
  const aging = W.topicTree([page("x/y", { verified_at: NOW - 8 * DAY })], false);
  assert.equal(W.folderFacts(aging, (p) => W.wantsLook(W.freshness(p, NOW))).get("x").look, false);
});

test("folder overview: its index page when live, never an archived one", () => {
  assert.equal(W.folderIndex(PAGES, "app.example/spec").slug, "app.example/spec/index");
  assert.equal(W.folderIndex(PAGES, "marketing"), null);
  assert.equal(W.folderIndex([page("m/index", { archived: true })], "m"), null, "an archived overview page is none");
  assert.equal(W.folderIndex(PAGES, ""), null);
});

// ------------------------------------------------------------------ folders kept closed

/** A store as a browser's: kept strings, and one that throws as private browsing or a full store does. */
const memoryStore = () => {
  const m = new Map();
  return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => void m.set(k, String(v)), removeItem: (k) => void m.delete(k) };
};
const throwing = { getItem: () => { throw new Error("SecurityError"); }, setItem: () => { throw new Error("QuotaExceededError"); }, removeItem: () => { throw new Error("SecurityError"); } };

test("closed folders: kept per project on the device, read back, and nothing breaks when the store can't be used", () => {
  const s = memoryStore();
  assert.deepEqual([...W.readShut(s, "prj_A")], []);
  W.writeShut(s, "prj_A", new Set(["app.example/spec", "marketing"]));
  assert.deepEqual([...W.readShut(s, "prj_A")].sort(), ["app.example/spec", "marketing"]);
  assert.deepEqual([...W.readShut(s, "prj_B")], [], "each project its own");
  W.writeShut(s, "prj_A", new Set());
  assert.equal(s.m.has(W.shutKey("prj_A")), false, "nothing closed keeps nothing");
  // Whatever else is there is not read as folders.
  s.setItem(W.shutKey("prj_C"), "{not json");
  assert.deepEqual([...W.readShut(s, "prj_C")], []);
  s.setItem(W.shutKey("prj_C"), JSON.stringify([1, "ok", null, "x".repeat(400)]));
  assert.deepEqual([...W.readShut(s, "prj_C")], ["ok"]);
  assert.deepEqual([...W.readShut(throwing, "prj_A")], []);
  assert.doesNotThrow(() => W.writeShut(throwing, "prj_A", new Set(["a"])));
  assert.doesNotThrow(() => W.writeShut(throwing, "prj_A", new Set()));
  assert.deepEqual([...W.readShut(null, "prj_A")], []);
});

test("closed folders: a page or folder opened by its address opens every folder above it", () => {
  const shut = new Set(["a1", "a1/b2/c3", "marketing"]);
  assert.deepEqual([...W.opened(shut, DEEP)].sort(), ["marketing"]);
  assert.deepEqual([...W.opened(shut, "a1/b2/c3", true)].sort(), ["marketing"], "a folder opens itself too");
  assert.deepEqual([...W.opened(shut, "a1/b2", true)].sort(), ["a1/b2/c3", "marketing"]);
  assert.equal(W.opened(shut, "top"), null, "nothing to open: nothing changes");
  assert.equal(W.opened(shut, "app.example/spec/hosting"), null);
});

// ------------------------------------------------------------------ moving

test("move: checked as the record checks it before anything is sent", () => {
  assert.equal(W.moveProblem("top", "", PAGES), "Say where the doc goes");
  assert.equal(W.moveProblem("rules", "elsewhere", PAGES), "The Rules doc stays where it is");
  assert.equal(W.moveProblem("top", "rules", PAGES), "That’s the Rules doc’s place");
  assert.equal(W.moveProblem("top", "top", PAGES), "That’s where it is now");
  assert.equal(W.moveProblem("top", "Bad Slug", PAGES), "Lowercase letters, digits, dashes and dots, starting and ending with a letter or digit");
  assert.equal(W.moveProblem("top", "a1/b2/c3/d4/e5/f6/x", PAGES), "At most 5 folders deep");
  assert.equal(W.moveProblem("top", "app.example/spec/hosting", PAGES), "A doc already uses that slug");
  assert.equal(W.moveProblem("top", "marketing/brand/archived", PAGES), "A doc already uses that slug", "an archived page's slug too");
  assert.equal(W.moveProblem("top", "app.example/spec/top", PAGES), "");
  assert.equal(W.moveProblem("top", "new.folder/deep/top/", PAGES), "", "a trailing slash is no part");
  // A folder: never into itself, never onto a page that stays, never past six parts.
  assert.equal(W.moveProblem("app.example", "app.example/old", PAGES, true), "A folder can’t move into itself");
  assert.equal(W.moveProblem("app.example", "site.example", PAGES, true), "");
  assert.equal(W.moveProblem("app.example", "app.examples", PAGES, true), "", "a name that only starts the same is another folder");
  assert.equal(W.moveProblem("marketing", "a1/b2/c3/d4", PAGES, true), "", "six parts deep is as deep as a slug goes");
  assert.equal(W.moveProblem("marketing", "a1/b2/c3/d4/e5", PAGES, true), "a1/b2/c3/d4/e5/brand/palette would be too long or too deep");
  assert.equal(W.moveProblem("app.example/spec", "top", PAGES, true), "A doc already uses top");
  assert.equal(W.moveProblem("nothing", "else", PAGES, true), "Nothing to move in that folder");
});

test("move: only the top, Playbooks and the Rules page's own slug stay; a folder under rules/ moves like any other", () => {
  assert.equal(W.folderStays(""), true, "the wiki's top");
  assert.equal(W.folderStays("playbooks"), true);
  assert.equal(W.folderStays("rules"), true, "the Rules page's own slug, as the record fixes it");
  for (const f of ["rules/sub", "rules/sub/deeper", "rules-old", "marketing"]) assert.equal(W.folderStays(f), false, f);
  // As a move of either is checked: the Rules page never moves, a folder under its slug may.
  assert.equal(W.moveProblem("rules", "elsewhere", [{ slug: "rules" }], true), "The Rules doc stays where it is");
  assert.equal(W.moveProblem("rules/sub", "archive/sub", [{ slug: "rules" }, { slug: "rules/sub/a" }], true), "");
});

test("move: a folder's targets as the record checks them: every page there now counts, the cap, old names", () => {
  // Flattening `a/b` into `a` would put `a/b/b` at `a/b`, a page this same move takes away: the record refuses it.
  const nested = [page("a/b"), page("a/b/b"), page("a/b/c")];
  assert.equal(W.moveProblem("a/b", "a", nested, true), "A doc already uses a/b");
  assert.equal(W.moveProblem("a/b", "z", nested, true), "");
  // At most 500 pages in one move.
  const many = Array.from({ length: W.MOVE_MOST + 1 }, (_, i) => page(`big/p${i}`));
  assert.equal(W.MOVE_MOST, 500);
  assert.equal(W.moveProblem("big", "huge", many, true), "A move takes at most 500 docs, and 501 are in this folder. Move its folders one at a time.");
  assert.equal(W.moveProblem("big", "huge", many.slice(0, W.MOVE_MOST), true), "");
  // A name made before dots were allowed (`notes-`) moves nowhere: no new page may take it. Said as that, not as depth.
  const legacy = [page("old/notes-"), page("old/fine")];
  assert.equal(W.moveProblem("old", "new", legacy, true), "old/notes- has a name docs can’t take any more. Rename it first.");
  assert.equal(W.moveProblem("marketing", "a1/b2/c3/d4/e5", PAGES, true), "a1/b2/c3/d4/e5/brand/palette would be too long or too deep");
  assert.match(W.moveProblem("old", `${"x".repeat(150)}`, [page("old/notes-long-enough")], true), /would be too long or too deep$/);
});

test("move: its answer read: moved with links updated, sent to Needs You, or refused in plain words", () => {
  const moved = W.moveOutcome({ ok: true, output: { kind: "wiki_moved", moved: [{ page: "wk_1", from: "top", to: "app.example/top", version: 3 }], relinked: ["a", "b"] } }, "top", "app.example/top");
  assert.deepEqual(moved, { kind: "moved", to: "app.example/top", pages: 1, relinked: 2 });
  const folder = W.moveOutcome({ ok: true, output: { kind: "wiki_moved", moved: [{ from: "m/a", to: "n/a" }, { from: "m/b", to: "n/b" }] } }, "m", "n/", true);
  assert.deepEqual(folder, { kind: "moved", to: "n", pages: 2, relinked: 0 });
  assert.deepEqual(W.moveOutcome({ ok: true, output: { kind: "raised", ask: { id: "ask_1", title: "Move" } } }, "top", "x"), { kind: "asked", ask: "ask_1" });
  // The record's own words name its commands and fields: said plainly instead.
  assert.deepEqual(W.moveOutcome({ ok: false, reason: "a folder never moves into itself: `a/b` is under `a`" }, "a", "a/b", true), { kind: "refused", why: "It wasn’t moved. Try again." });
  assert.deepEqual(W.moveOutcome({ ok: false, reason: "the hub is busy" }, "a", "b"), { kind: "refused", why: "The hub is busy" });
  assert.deepEqual(W.moveOutcome({ ok: true, output: { kind: "done" } }, "a", "b"), { kind: "refused", why: "It wasn’t moved. Try again." });
  // The outcome is told in a toast (U6-W2, A19 point 16): its words name the place, never the record's ids.
  for (const o of [moved, folder]) assert.doesNotMatch(W.moveToast(true, o.to, o === folder), /\u00B7|\bwk_|wiki[._]/);
});

// ------------------------------------------------------------------ the editor's Markdown

test("insert: at the caret or over what is chosen, the caret after it or on the words to type over", () => {
  assert.deepEqual(E.insertAt("ab", 1, 1, "X"), { value: "aXb", from: 2, to: 2 });
  assert.deepEqual(E.insertAt("abcd", 1, 3, "X"), { value: "aXd", from: 2, to: 2 });
  assert.deepEqual(E.insertAt("abcd", 3, 1, "X"), { value: "aXd", from: 2, to: 2 }, "a backwards choice");
  assert.deepEqual(E.insertAt("ab", 9, 9, "X"), { value: "abX", from: 3, to: 3 }, "past the end: at the end");
  assert.deepEqual(E.insertAt("ab", 1, 1, "[[page]]", { from: 2, to: 6 }), { value: "a[[page]]b", from: 3, to: 7 });
  // A block on lines of its own, blank lines kept around it, never doubled.
  assert.deepEqual(E.asBlock("", 0, "B"), { text: "B\n", lead: 0 });
  assert.deepEqual(E.asBlock("text", 4, "B"), { text: "\n\nB\n", lead: 2 });
  assert.deepEqual(E.asBlock("text\n", 5, "B"), { text: "\nB\n", lead: 1 });
  assert.deepEqual(E.asBlock("text\n\n", 6, "B"), { text: "B\n", lead: 0 });
  assert.deepEqual(E.asBlock("one\ntwo", 4, "B"), { text: "\nB\n\n", lead: 1 });
  assert.deepEqual(E.asBlock("one two", 3, "B"), { text: "\n\nB\n\n", lead: 2 });
});

test("pictures: the wiki's own address in the Markdown, its words from the file's name, brackets escaped", () => {
  assert.equal(E.imageMarkdown("Release flow", WAS), `![Release flow](pill-wiki-asset://${WAS})`);
  assert.equal(E.imageMarkdown("a [tiny] \\ dot", WAS), `![a \\[tiny\\] \\\\ dot](pill-wiki-asset://${WAS})`);
  assert.equal(E.altFrom("release-flow_v2.png"), "release flow v2");
  assert.equal(E.altFrom("C:\\shots\\Screen Shot 2026.png"), "Screen Shot 2026");
  assert.equal(E.altFrom(".png"), "Picture");
  // Cut at 120 characters, never inside one: no half an emoji (a lone surrogate the hub could not read in the frame).
  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  const party = E.altFrom("a" + "🎉".repeat(100) + ".png");
  assert.equal(party, "a" + "🎉".repeat(100), "101 characters (201 UTF-16 units): all kept");
  const cleaned = E.altFrom(E.cleanFilename("a" + "🎉".repeat(100) + ".png"));
  assert.equal(cleaned, "a" + "🎉".repeat(62), "as the upload names it: 125 units, once cut mid-emoji at 120");
  const longer = E.altFrom("a" + "🎉".repeat(200) + ".png");
  assert.equal([...longer].length, 120);
  assert.equal(longer, "a" + "🎉".repeat(119));
  for (const alt of [party, cleaned, longer]) {
    assert.doesNotMatch(alt, lone, "no lone surrogate");
    assert.doesNotMatch(JSON.stringify({ alt }), /\\ud[89a-f][0-9a-f]{2}/i, "no surrogate escaped alone in the frame");
  }
  // What the editor writes is a picture the page draws, and only on a wiki page.
  const md = E.imageMarkdown(E.altFrom("logo.svg"), WAS);
  const src = /\]\(([^)]+)\)/.exec(md)[1];
  assert.deepEqual(R.imageRef(src), { kind: "wikiAsset", asset: WAS });
  assert.ok(R.imageSrc(src, true));
  assert.equal(R.imageSrc(src, false), null);
  assert.deepEqual(E.assetsIn(`${md}\n![x](pill-wiki-asset://${WAS2}) and ![again](pill-wiki-asset://${WAS})`), [WAS, WAS2]);
  assert.deepEqual(E.assetsIn("![x](https://example.invalid/a.png) ![y](was_short)"), []);
  // The hub's answer: its id, or its `uri`.
  assert.equal(E.uploadedAsset({ kind: "wiki_asset", id: WAS, uri: `pill-wiki-asset://${WAS}` }), WAS);
  assert.equal(E.uploadedAsset({ uri: `pill-wiki-asset://${WAS2}` }), WAS2);
  assert.equal(E.uploadedAsset({ id: "att_01J8ZZZZZZZZZZZZZZZZZZZZZZ" }), null);
  assert.equal(E.uploadedAsset(null), null);
});

test("pictures: what is taken out of a file's name is what the hub's `invisible` refuses, and only that, U+0000..10FFFF", () => {
  const hidden = hubHidden();
  const differ = [];
  for (let cp = 0; cp <= 0x10ffff && differ.length <= 16; cp++) {
    // A Rust char is never a surrogate; a folder mark reads `-`.
    if ((cp >= 0xd800 && cp <= 0xdfff) || cp === 0x2f || cp === 0x5c) continue;
    const refused = cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f) || cp === 0x200c || cp === 0x200d || hidden(cp);
    const c = String.fromCodePoint(cp);
    if (E.cleanFilename(`a${c}b.png`) !== (refused ? "ab.png" : `a${c}b.png`)) differ.push(cp.toString(16).padStart(4, "0"));
  }
  assert.deepEqual(differ, [], "code points the hub refuses and cleanFilename keeps, or the other way");
});

test("pictures: a file's name made one the hub keeps before it is sent: nothing invisible, at most 255 bytes, its extension kept", () => {
  const bytes = (s) => new TextEncoder().encode(s).length;
  // What shows nothing or turns text around, the hub's set: taken out.
  assert.equal(E.cleanFilename("logo\u200F.png"), "logo.png", "RLM");
  assert.equal(E.cleanFilename("re\u200Dport.png"), "report.png", "ZWJ");
  assert.equal(E.cleanFilename("soft\u00ADhyphen\u2060joined\uFEFF.png"), "softhyphenjoined.png");
  assert.equal(E.cleanFilename("\u202Egnp.exe\u202C.png"), "gnp.exe.png", "a right-to-left override");
  assert.equal(E.cleanFilename("tab\there\u0007\u0085.png"), "tabhere.png", "controls");
  assert.equal(E.cleanFilename("tagged\u{E0067}\u{E007F}\u061C\u180E\uFFF9.png"), "tagged.png", "tags and the rest of the set");
  // Every one the hub's `invisible` names, and nothing it doesn't.
  for (const c of ["\u00AD", "\u061C", "\u180E", "\u200B", "\u200F", "\u202A", "\u202E", "\u2060", "\u2064", "\u2065", "\u2066", "\u206F", "\uFEFF", "\uFFF0", "\uFFF8", "\uFFF9", "\uFFFB", "\u034F", "\u115F", "\u1160", "\u17B4", "\u17B5", "\u3164", "\uFFA0", "\u{1BCA0}", "\u{1BCA3}", "\u{1D173}", "\u{1D17A}", "\u{E0000}", "\u{E007F}", "\u{E0080}", "\u{E00FF}", "\u{E01F0}", "\u{E0FFF}", "\u0000", "\u001F", "\u007F", "\u009F"])
    assert.equal(E.cleanFilename(`a${c}b.png`), "ab.png", `U+${c.codePointAt(0).toString(16)}`);
  // Format marks that show (Arabic number signs, Syriac and Kaithi marks) stay.
  for (const c of ["\u0600", "\u0605", "\u06DD", "\u070F", "\u0890", "\u0891", "\u08E2", "\u{110BD}", "\u{110CD}"]) assert.equal(E.cleanFilename(`a${c}b.png`), `a${c}b.png`, `U+${c.codePointAt(0).toString(16)}`);
  // Emoji, other scripts and the name as written are kept.
  assert.equal(E.cleanFilename("team 🎉 photo.png"), "team 🎉 photo.png");
  assert.equal(E.cleanFilename("👩\u200D💻.png"), "👩💻.png", "an emoji sequence loses only its joiner");
  assert.equal(E.cleanFilename("صورة الفريق.JPG"), "صورة الفريق.JPG");
  assert.equal(E.cleanFilename("  release-flow_v2.png "), "release-flow_v2.png");
  assert.equal(E.cleanFilename("a/b\\c.png"), "a-b-c.png", "one name, no folders");
  // Too long: cut to 255 bytes, never inside a character, the extension kept.
  const long = E.cleanFilename("é".repeat(200) + ".png");
  assert.ok(bytes(long) <= 255, `${bytes(long)} bytes`);
  assert.equal(long, "é".repeat(125) + ".png");
  const emoji = E.cleanFilename("🎉".repeat(100) + ".jpeg");
  assert.ok(bytes(emoji) <= 255);
  assert.match(emoji, /^(🎉)+\.jpeg$/u, "whole emoji only");
  assert.equal(emoji, "🎉".repeat(62) + ".jpeg");
  const ascii = E.cleanFilename("a".repeat(300) + ".webp");
  assert.equal(bytes(ascii), 255);
  assert.ok(ascii.endsWith(".webp"));
  // Cut where a space was: no space left before the extension.
  assert.equal(E.cleanFilename("a".repeat(250) + " bcdefg.png"), "a".repeat(250) + ".png");
  // A line or paragraph separator in a long name: its extension kept all the same (an SVG without it is refused).
  const sep = E.cleanFilename("a".repeat(150) + "\u2028" + "b".repeat(150) + ".svg");
  assert.equal(sep, "a".repeat(150) + "\u2028" + "b".repeat(98) + ".svg");
  assert.equal(bytes(sep), 255);
  assert.equal(E.imageProblem({ name: sep, type: "image/svg+xml", size: 10 }), "");
  const para = E.cleanFilename("x".repeat(200) + "\u2029" + "y".repeat(100) + ".png");
  assert.equal(para, "x".repeat(200) + "\u2029" + "y".repeat(48) + ".png");
  assert.equal(bytes(para), 255);
  assert.equal(E.cleanFilename("a\u2028b\u2029" + "c".repeat(300) + ".PNG").slice(-4), ".PNG");
  // Exactly 255 bytes already: kept as it is.
  const just = "a".repeat(251) + ".png";
  assert.equal(E.cleanFilename(just), just);
  // Nothing left before the extension: a plain name of its own, the extension from the name, else the type.
  assert.equal(E.cleanFilename("\u200F\u200E.png"), "pasted-image.png");
  assert.equal(E.cleanFilename("\u200B.svg", "image/svg+xml"), "pasted-image.svg");
  assert.equal(E.cleanFilename("\u2066\u2069", "image/jpeg"), "pasted-image.jpg");
  assert.equal(E.cleanFilename("", "image/webp"), "pasted-image.webp");
  assert.equal(E.cleanFilename("..png"), "pasted-image.png");
  // What it makes is always a name the hub's checks pass, and a picture's checks read the same.
  for (const n of [long, emoji, ascii, E.cleanFilename("\u200F\u200E.png")]) assert.equal(E.imageProblem({ name: n, type: "image/png", size: 10 }), "");
});

test("pictures: only PNG, JPEG, WebP, GIF, AVIF and SVG within the wiki's sizes, said plainly", () => {
  const MB = 1 << 20;
  const ok = (name, type, size = 1000) => E.imageProblem({ name, type, size });
  for (const [n, t] of [["a.png", "image/png"], ["a.jpg", "image/jpeg"], ["a.webp", "image/webp"], ["a.gif", "image/gif"], ["a.avif", "image/avif"], ["a.svg", "image/svg+xml"], ["a.png", ""], ["a.JPEG", ""], ["a.avif", ""]]) assert.equal(ok(n, t), "", `${n} ${t}`);
  const NOT = "Only PNG, JPEG, WebP, GIF, AVIF or SVG pictures can go in a doc";
  assert.equal(E.NOT_A_PICTURE(), NOT);
  assert.equal(ok("a.pdf", "application/pdf"), NOT);
  assert.equal(ok("a.heic", "image/heic"), NOT);
  assert.equal(ok("a.txt", ""), NOT);
  // The hub keeps AVIF (`pill_proto::wiki::WIKI_ASSET_TYPES`): the picker offers it.
  assert.ok(E.IMAGE_ACCEPT.split(",").includes("image/avif") && E.IMAGE_ACCEPT.split(",").includes(".avif"));
  assert.equal(E.pastedName({ name: "", type: "image/avif" }, 2), "pasted-2.avif");
  assert.equal(ok("logo", "image/svg+xml"), "An SVG needs a name ending in .svg");
  assert.equal(ok("a.png", "image/png", 0), "That picture is empty");
  assert.equal(ok("a.png", "image/png", 8 * MB), "");
  assert.equal(ok("a.png", "image/png", 8 * MB + 1), "That picture is too big: a picture can be up to 8 MB");
  assert.equal(ok("a.svg", "image/svg+xml", 2 * MB + 1), "That picture is too big: an SVG can be up to 2 MB");
  assert.equal(E.pastedName({ name: "image.png", type: "image/png" }, 3), "pasted-3.png");
  assert.equal(E.pastedName({ name: "", type: "image/jpeg" }, 1), "pasted-1.jpg");
  assert.equal(E.pastedName({ name: "diagram.webp", type: "image/webp" }, 1), "diagram.webp");
  assert.equal(E.uploadRefusal("a wiki picture holds at most 8 MiB, an SVG at most 2 MiB"), "That picture is too big: a picture can be up to 8 MB, an SVG up to 2 MB");
  assert.equal(E.uploadRefusal("an SVG is kept only from a file named `.svg`"), "An SVG needs a name ending in .svg");
  assert.equal(E.uploadRefusal("`wiki.asset_upload` failed: wk_1"), "The picture didn’t upload. Try again.");
  // Room and the name before size: their refusals say "at most" too, and are no picture too big.
  assert.equal(E.uploadRefusal("the Example wiki keeps at most 2000 pictures: reuse one `wiki_asset_list` gives"), "This wiki has no room for more pictures");
  assert.equal(E.uploadRefusal("a file name is at most 255 bytes"), "That filename is too long. Rename it and try again.");
  assert.equal(E.uploadRefusal("a file name is one name, with no folders in it and nothing invisible"), "That filename contains unsupported characters. Rename it and try again.");
  assert.equal(E.uploadRefusal("an SVG holds at most 2 MiB"), "That picture is too big: a picture can be up to 8 MB, an SVG up to 2 MB");
  assert.equal(E.uploadRefusal("a wiki asset is a picture: PNG, JPEG, GIF, WebP, AVIF or SVG, found by its bytes; these are none of them"), "That file isn’t a picture the wiki can keep");
  for (const r of ["x", "a wiki picture holds at most 8 MiB", "`wiki.asset_upload`"]) assert.doesNotMatch(E.uploadRefusal(r), /`|\bwk_|wiki[._]|MiB/);
});

test("toolbar: each block it writes is drawn as that block, never as its words", () => {
  const split = (text) => S.split(text, { wiki: true }).filter((p) => p.kind !== "md" || p.text.trim());
  // A callout.
  const co = split(E.CALLOUT().text);
  assert.equal(co.length, 1);
  assert.equal(co[0].kind, "callout");
  assert.equal(co[0].tone, "note");
  assert.equal(E.CALLOUT().text.slice(E.CALLOUT().select.from, E.CALLOUT().select.to), "Something worth knowing");
  // A palette: its swatches read, none skipped.
  const pal = split(E.PALETTE().text);
  assert.equal(pal[0].kind, "palette");
  const p = B.parsePalette(pal[0].body);
  assert.deepEqual(p.swatches.map((s) => [s.name, s.hex, s.token, s.usage]), [
    ["Ink", "#121311", "--ink", "Body text"],
    ["Paper", "#F4F4F1", "--paper", "Page background"],
  ]);
  assert.deepEqual(p.skipped, []);
  // A gallery of the page's own pictures: every one shown, none refused.
  const gal = E.gallerySnippet([WAS, WAS2]);
  const g = split(gal.text);
  assert.equal(g[0].kind, "gallery");
  const parsed = B.parseGallery(g[0].body);
  assert.equal(parsed.columns, 2);
  assert.equal(parsed.refused, 0);
  assert.deepEqual(parsed.figures.map((f) => [f.src, f.caption, f.verdict]), [
    [`pill-wiki-asset://${WAS}`, "Caption 1", "do"],
    [`pill-wiki-asset://${WAS2}`, "Caption 2", "do"],
  ]);
  assert.equal(gal.text.slice(gal.select.from, gal.select.to), "Caption 1");
  assert.equal(B.parseGallery(E.gallerySnippet(Array(10).fill(WAS)).text.split("\n").slice(1, -1).join("\n")).figures.length, E.GALLERY_PICK);
  // A link to a page: the slug chosen to type over, then a live link once typed.
  const l = E.linkSnippet();
  assert.equal(l.text.slice(l.select.from, l.select.to), "doc");
  assert.deepEqual(L.wikiLinks(E.linkSnippet("app.example/spec/hosting").text, "x").map((k) => k.slug), ["app.example/spec/hosting"]);
  // Put in mid-paragraph, a block still stands on lines of its own.
  const b = E.asBlock("Intro words", 5, E.CALLOUT().text);
  const doc = "Intro words".slice(0, 5) + b.text + "Intro words".slice(5);
  assert.deepEqual(split(doc).map((x) => x.kind), ["md", "callout", "md"]);
});

test("no product, brand or personal names in the new wiki sources", async () => {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  for (const f of ["wiki/Wiki.tsx", "wiki/WikiEditor.tsx", "wiki/WikiFolder.tsx", "wiki/WikiMove.tsx", "wiki/editing.ts", "wiki/assetUpload.ts", "wiki/words.ts"]) {
    const text = asEnglish(readFileSync(fileURLToPath(new URL(`../src/${f}`, import.meta.url)), "utf8"));
    assert.doesNotMatch(text, /pill\.dev|abdullah|ardud/i, f);
    // No middle dot anywhere a person reads.
    assert.doesNotMatch(text, /\u00B7/, f);
  }
});

// ------------------------------------------------------------------ what a paste or a drop puts on a page

/** A clipboard or a drop as a page has it: its files (some only as items), and the words beside them. */
const transfer = ({ files = [], items = [], words = {} } = {}) => ({
  files,
  items: items.map((f) => ({ kind: "file", getAsFile: () => f })),
  types: files.length || items.length ? ["Files"] : [],
  getData: (t) => words[t] ?? "",
});
const png = (name, size = 64) => new File([new Uint8Array(size).fill(1)], name, { type: "image/png" });

test("paste: pictures only when they are what was meant, the wiki's kinds only; items without files count", () => {
  const pictures = (dt) => E.imageFiles(P.pastedFiles(dt)).map((f) => f.name);
  // A screenshot: a file, or only an item (Chrome, Safari, iOS), with no words.
  assert.deepEqual(pictures(transfer({ files: [png("image.png")] })), ["image.png"]);
  assert.deepEqual(pictures(transfer({ items: [png("")] })), ["pasted-image.png"]);
  // Cells copied from a spreadsheet carry a picture of themselves beside the words: the words are pasted.
  assert.deepEqual(pictures(transfer({ files: [png("image.png")], words: { "text/plain": "a\tb\n1\t2", "text/html": "<table><tr><td>a</td></tr></table>" } })), []);
  assert.deepEqual(pictures(transfer({ files: [png("image.png")], words: { "text/plain": "Q3 plan", "text/html": '<meta name="ProgId" content="Word.Document">' } })), []);
  assert.deepEqual(pictures(transfer({ files: [png("")], words: { "text/plain": "first line\nsecond line" } })), []);
  // A picture copied from a page, its address beside it: the picture.
  assert.deepEqual(pictures(transfer({ files: [png("image.png")], words: { "text/plain": "https://example.com/a.png" } })), ["image.png"]);
  // Files copied from a folder: only the pictures the wiki keeps go up.
  const pdf = new File(["%PDF"], "spec.pdf", { type: "application/pdf" });
  const avif = new File([new Uint8Array(8)], "hero.avif", { type: "image/avif" });
  const heic = new File([new Uint8Array(8)], "shot.heic", { type: "image/heic" });
  assert.deepEqual(pictures(transfer({ files: [pdf, png("logo.png"), avif, heic] })), ["logo.png", "hero.avif"]);
  assert.deepEqual(pictures(transfer({ files: [pdf] })), []);
  assert.deepEqual(P.pastedFiles(transfer({ files: [pdf] })).map((f) => f.name), ["spec.pdf"], "a file was meant: said as no picture, not pasted as words");
  assert.deepEqual(pictures(transfer()), []);
  assert.deepEqual(pictures(null), []);
});

test("drop: every file a drop carries, from its files and its items once each, filtered to the wiki's pictures", () => {
  const a = png("a.png", 10);
  const b = png("b.png", 20);
  const txt = new File(["just words"], "notes.txt", { type: "text/plain" });
  // Listed in both: once.
  assert.deepEqual(E.imageFiles(P.filesOf(transfer({ files: [a, b], items: [a, b] }))).map((f) => f.name), ["a.png", "b.png"]);
  // Only as items (a drop from some apps): still there.
  assert.deepEqual(E.imageFiles(P.filesOf(transfer({ items: [b] }))).map((f) => f.name), ["b.png"]);
  // A file that says no type, named as a picture: kept by its name; one that says no type and no picture's name: not.
  const bare = new File([new Uint8Array(4)], "scan.JPG", { type: "" });
  const nameless = new File([new Uint8Array(4)], "README", { type: "" });
  assert.deepEqual(E.imageFiles(P.filesOf(transfer({ files: [txt, bare, nameless] }))).map((f) => f.name), ["scan.JPG"]);
  assert.deepEqual(E.imageFiles(P.filesOf(transfer({ files: [txt] }))), []);
});
