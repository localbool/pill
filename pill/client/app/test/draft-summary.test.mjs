// A draft's row in the sidebar reads as the member wrote it, never as the wire keeps it: the composer's tokens
// (`[[pill:att:…]]`, `[[pill:ref:…]]`, `[[pill:file:…]]`) and the hub's links (`pill-att://`, `pill-ref://`,
// `pill-file://`) by their names and titles, the files it carries apart from its words, and no id anywhere. The pure
// reading (`userText.gistOf`) first, then the draft's own (`drafts.draftSummary`) with the entity resolver stood in.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const J = JSON.stringify;
const ATT = "att_01ARZ3NDEKTSV4RRFFQ69G5FAY";
const ATT2 = "att_01ARZ3NDEKTSV4RRFFQ69G5FB0";
const ATT3 = "att_01ARZ3NDEKTSV4RRFFQ69G5FB1";
const THR = "thr_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const OUT = "out_01ARZ3NDEKTSV4RRFFQ69G5FAW";
const SHOT = "Screenshot 2026-12-09 at 6.35.41_PM.png";

const U = await load("attach/userText");

// The resolver as the app has it, stood in: titles known by id, every id asked for kept.
const ENTITIES = `const entityOf = (id) => (globalThis.__titles.has(id) ? globalThis.__titles.get(id) : undefined); const resolveIds = (ids) => (globalThis.__asked.push(...ids), Promise.resolve(new Map())); const titleNow = () => "";`;
globalThis.__titles = new Map();
globalThis.__asked = [];
const D = await load("drafts", { "./attach/entities": ENTITIES });

/** Nothing of the wire's form, and no id of any kind. */
const clean = (s) => !/\[\[pill:|pill-(att|ref|file):\/\/|\b(att|thr|out|itm|nod)_[0-9A-Z]/.test(s);

test("a picture with words: the words lead, the picture is listed apart, on the same line or the one before", () => {
  for (const text of [`[[pill:att:${ATT}:${SHOT}]] When drafts involve attachments`, `[[pill:att:${ATT}:${SHOT}]]\nWhen drafts involve attachments`, `When drafts involve   [[pill:att:${ATT}:${SHOT}]]   attachments`]) {
    const g = U.gistOf(text);
    assert.equal(g.words, "When drafts involve attachments", J(text));
    assert.deepEqual(g.attachments, [{ id: ATT, name: SHOT, image: true }]);
    assert.ok(clean(g.words), g.words);
  }
});

test("only files: one by its name, more by how many and of what", () => {
  assert.deepEqual(U.gistOf(`[[pill:att:${ATT}:${SHOT}]]`), { words: "", attachments: [{ id: ATT, name: SHOT, image: true }] });
  const two = U.gistOf(`[[pill:att:${ATT}:a.png]] [[pill:att:${ATT2}:b.jpg]]`);
  assert.equal(two.words, "");
  assert.equal(U.carriedLabel(two.attachments), "2 images");
  assert.equal(U.carriedLabel(U.gistOf(`[[pill:att:${ATT}:a.pdf]]\n[[pill:att:${ATT2}:notes.txt]]`).attachments), "2 files");
  assert.equal(U.carriedLabel(U.gistOf(`[[pill:att:${ATT}:a.png]][[pill:att:${ATT2}:b.pdf]][[pill:att:${ATT3}:c.zip]]`).attachments), "3 attachments");
  assert.equal(U.carriedLabel([{ id: ATT, name: "", image: true }]), "Image");
  assert.equal(U.carriedLabel([{ id: ATT, name: "", image: false }]), "Attachment");
  assert.equal(U.carriedLabel([]), "");
  // The same file twice is listed once.
  assert.equal(U.gistOf(`[[pill:att:${ATT}:a.png]] and again ![a.png](pill-att://${ATT})`).attachments.length, 1);
});

test("a reference reads as its title, else its kind's word; a file on a node as its name; never an id", () => {
  assert.equal(U.gistOf(`Look at [[pill:ref:thread:${THR}]] now`, (id) => (id === THR ? "Payments" : "")).words, "Look at Payments now");
  assert.equal(U.gistOf(`Look at [[pill:ref:thread:${THR}]] now`, () => "").words, "Look at Thread now");
  assert.equal(U.gistOf(`For [[pill:ref:outcome:${OUT}]]`, () => "").words, "For Outcome");
  assert.equal(U.gistOf(`Fix [[pill:file:nod_01ARZ3NDEKTSV4RRFFQ69G5FAZ:/path/to/Sidebar.tsx]] please`).words, "Fix Sidebar.tsx please");
  assert.equal(U.gistOf(`Fix [[pill:file::app/[id]/page.tsx]]`).words, "Fix page.tsx");
  // Only a message that names an entity asks for a title.
  let asked = 0;
  U.gistOf(`plain words [[pill:att:${ATT}:a.png]] [[pill:file::x.ts]]`, () => (asked++, ""));
  assert.equal(asked, 0);
});

test("the hub's links read as the composer's tokens do", () => {
  const g = U.gistOf(`See ![shot.png](pill-att://${ATT}) and [Payments](pill-ref://thread/${THR}) in [Sidebar.tsx](pill-file://nod_1/src/Sidebar.tsx)`, () => "");
  assert.equal(g.words, "See and Payments in Sidebar.tsx");
  assert.deepEqual(g.attachments, [{ id: ATT, name: "shot.png", image: true }]);
  // The hub's own label for a chip (`thread: "Title" (thr_…)`) reads as its title.
  assert.equal(U.gistOf(`[thread: "Payments" (${THR})](pill-ref://thread/${THR})`, () => "").words, "Payments");
  assert.ok(clean(g.words), g.words);
});

test("edge cases: brackets in a name, spaces closed up, blank words", () => {
  const g = U.gistOf(`[[pill:att:${ATT}:report[1].pdf]]`);
  assert.deepEqual(g.attachments, [{ id: ATT, name: "report[1].pdf", image: false }]);
  assert.equal(U.gistOf(`a    b\t\tc`).words, "a b c");
  assert.deepEqual(U.gistOf("   \n\t\n"), { words: "", attachments: [] });
  assert.deepEqual(U.gistOf(""), { words: "", attachments: [] });
  // A fenced block's first line of code, not its fence.
  assert.equal(U.gistOf("```js\nlet x = 1\n```").words, "let x = 1");
  // Inline code reads as its words.
  assert.equal(U.gistOf("run `npm test` now").words, "run npm test now");
});

test("a draft's row: words cut at 120, else what it carries, else what it starts; never a token or an id", () => {
  D.keepDraft("new:home", `[[pill:att:${ATT}:${SHOT}]]\nWhen drafts involve attachments`);
  let s = D.draftSummary("new:home");
  assert.equal(s.text, "When drafts involve attachments");
  assert.equal(s.worded, true);
  assert.deepEqual(s.attachments, [{ id: ATT, name: SHOT, image: true }]);
  assert.equal(D.draftPreview("new:home"), "When drafts involve attachments");

  D.keepDraft("new:home", `[[pill:att:${ATT}:${SHOT}]]`);
  s = D.draftSummary("new:home", "New thread");
  assert.deepEqual({ text: s.text, worded: s.worded }, { text: SHOT, worded: false });

  D.keepDraft("new:prj_1", `[[pill:att:${ATT}:a.png]] [[pill:att:${ATT2}:b.png]]`);
  assert.equal(D.draftPreview("new:prj_1", "New discussion"), "2 images");

  D.keepDraft("new:home", `${"word ".repeat(40)}[[pill:att:${ATT}:a.png]]`);
  s = D.draftSummary("new:home");
  assert.ok(s.text.length <= 120 && s.text.endsWith("…"), s.text);
  assert.ok(clean(s.text), s.text);

  // A draft of only citations, comments or references: what it starts, as before.
  D.clearDraft("new:home");
  D.keepPart("notes", "new:home", [{ text: "a comment" }]);
  assert.equal(D.draftPreview("new:home"), "New thread");
  assert.equal(D.draftPreview("new:home", "Fallback"), "Fallback");
  D.keepPart("cites", "new:prj_2", [{ text: "q" }]);
  assert.equal(D.draftPreview("new:prj_2"), "New discussion");
  D.keepPart("refs", "thr_x", [{ id: THR }]);
  assert.equal(D.draftPreview("thr_x"), "Draft");
  D.clearDraft("new:home");
  assert.deepEqual(D.draftSummary("new:home"), { text: "New thread", attachments: [], worded: false });
});

test("a draft's reference: its title once known, its kind's word until then, asked for once", async () => {
  globalThis.__asked.length = 0;
  D.keepDraft("new:home", `Review [[pill:ref:thread:${THR}]] first`);
  assert.equal(D.draftPreview("new:home"), "Review Thread first");
  assert.deepEqual(globalThis.__asked, [THR], "asked for");
  D.draftPreview("new:home");
  assert.deepEqual(globalThis.__asked, [THR], "not asked again at once");
  globalThis.__titles.set(THR, { kind: "thread", id: THR, title: "Payments" });
  assert.equal(D.draftPreview("new:home"), "Review Payments first");
  // One that does not resolve keeps its kind's word.
  globalThis.__titles.set(OUT, null);
  D.keepDraft("new:home", `[[pill:ref:outcome:${OUT}]]`);
  assert.equal(D.draftPreview("new:home"), "Outcome");
  D.clearDraft("new:home");
});

test("the composer's tokens in code are chips there too: carried apart, read by name, never left as words", () => {
  const T = (id) => (id === THR ? "Payments" : "");
  // A fence left open, a picture pasted in it.
  let g = U.gistOf("```\n[[pill:att:" + ATT + ":" + SHOT + "]]", T);
  assert.deepEqual(g, { words: "", attachments: [{ id: ATT, name: SHOT, image: true }] });
  // A closed fence.
  g = U.gistOf("```js\n[[pill:att:" + ATT + ":shot.png]]\n```", T);
  assert.deepEqual(g, { words: "", attachments: [{ id: ATT, name: "shot.png", image: true }] });
  // Inline code.
  g = U.gistOf("`[[pill:att:" + ATT + ":shot.png]]` look", T);
  assert.deepEqual(g, { words: "look", attachments: [{ id: ATT, name: "shot.png", image: true }] });
  // A reference and a file on a node in a fence.
  assert.equal(U.gistOf("```\nsee [[pill:ref:thread:" + THR + "]]\n```", T).words, "see Payments");
  assert.equal(U.gistOf("```\nsee [[pill:ref:outcome:" + OUT + "]]\n```", T).words, "see Outcome");
  assert.equal(U.gistOf("```\nopen [[pill:file:nod_01ARZ3NDEKTSV4RRFFQ69G5FAZ:/work/src/Sidebar.tsx]]\n```", T).words, "open Sidebar.tsx");
  // Words, then a fence holding a picture.
  g = U.gistOf("Look at this\n```\n[[pill:att:" + ATT + ":a.png]]\n```", T);
  assert.deepEqual(g, { words: "Look at this", attachments: [{ id: ATT, name: "a.png", image: true }] });
  for (const t of ["```\n[[pill:att:" + ATT + ":x.pdf]] y", "`[[pill:att:" + ATT + ":x.pdf]]`"]) assert.ok(clean(U.gistOf(t, T).words), t);
});

test("where a file stood before a mark, no space is left; prose without one is as written", () => {
  assert.equal(U.gistOf(`Compare [[pill:att:${ATT}:a.png]] and [[pill:att:${ATT2}:b.png]].`).words, "Compare and.");
  assert.equal(U.gistOf(`Here: [[pill:att:${ATT}:x.png]], thoughts?`).words, "Here:, thoughts?");
  assert.equal(U.gistOf(`(see [[pill:att:${ATT}:x.png]])`).words, "(see)");
  assert.equal(U.gistOf(`Wait , what ?`).words, "Wait , what ?", "untouched where nothing was taken out");
  assert.equal(U.gistOf(`a [[pill:att:${ATT}:x.png]] b , c`).words, "a b , c", "only where a file stood");
});

test("a carried file named by its id is unnamed: never an id", () => {
  const g = U.gistOf(`[${ATT}](pill-att://${ATT})`);
  assert.deepEqual(g.attachments, [{ id: ATT, name: "", image: false }]);
  assert.equal(U.carriedLabel(g.attachments), "Attachment");
  const shown = U.gistOf(`![${ATT}](pill-att://${ATT})`);
  assert.deepEqual(shown.attachments, [{ id: ATT, name: "", image: true }]);
  assert.equal(U.carriedLabel(shown.attachments), "Image");
  const pic = U.gistOf(`[[pill:att:${ATT}:${ATT}.png]]`);
  assert.equal(pic.attachments[0].name, "");
  assert.equal(U.carriedLabel(pic.attachments), "Image");
  D.keepDraft("new:home", `![${ATT}](pill-att://${ATT})`);
  assert.ok(clean(D.draftPreview("new:home")), D.draftPreview("new:home"));
  D.clearDraft("new:home");
});

test("the ids a draft's rows asked about are kept to a bound", () => {
  const ULID = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  const id = (n) => `thr_${"0".repeat(22)}${[3, 2, 1, 0].map((p) => ULID[Math.floor(n / 32 ** p) % 32]).join("")}`;
  const many = Array.from({ length: 700 }, (_, n) => `[[pill:ref:thread:${id(n)}]]`).join(" ");
  D.keepDraft("new:home", many);
  D.draftSummary("new:home");
  assert.ok(D.askedCount() <= 500, String(D.askedCount()));
  assert.ok(D.askedCount() > 0);
  D.clearDraft("new:home");
});

test("the composer's tokens are read before the markdown: a backtick in a name opens no code", () => {
  const T = (id) => (id === THR ? "Payments" : "");
  // A name with a backtick, and another backtick later in the same paragraph.
  let g = U.gistOf("[[pill:att:" + ATT + ":my`shot.png]] run `ls` now", T);
  assert.deepEqual(g, { words: "run ls now", attachments: [{ id: ATT, name: "my`shot.png", image: true }] });
  // Two such names: neither pairs with the other.
  g = U.gistOf("[[pill:att:" + ATT + ":a`.png]] and [[pill:att:" + ATT2 + ":b`.pdf]] done", T);
  assert.deepEqual(g, { words: "and done", attachments: [{ id: ATT, name: "a`.png", image: true }, { id: ATT2, name: "b`.pdf", image: false }] });
  // A file on a node whose path holds one, then inline code.
  assert.equal(U.gistOf("open [[pill:file::src/a`b.ts]] then `x` and [[pill:ref:thread:" + THR + "]]", T).words, "open a`b.ts then x and Payments");
  // Where code really is, its tokens are still chips.
  assert.deepEqual(U.gistOf("`see [[pill:att:" + ATT + ":x`y.png]]` ok", T), { words: "see ok", attachments: [{ id: ATT, name: "x`y.png", image: true }] });
  for (const t of ["[[pill:att:" + ATT + ":my`shot.png]] run `ls` now", "a [[pill:ref:outcome:" + OUT + "]] `b` [[pill:att:" + ATT + ":c`d.png]]"]) assert.ok(clean(U.gistOf(t, T).words), t);
});

test("a token on a fence's first line is still read: a file carried, nothing left of it", () => {
  const T = () => "";
  // Pasted right after the fence was typed, before Enter: the fence's first line is not read for words.
  assert.deepEqual(U.gistOf("```[[pill:att:" + ATT + ":" + SHOT + "]]", T), { words: "", attachments: [{ id: ATT, name: SHOT, image: true }] });
  assert.deepEqual(U.gistOf("```[[pill:att:" + ATT + ":shot.png]]\nlet x = 1\n```", T), { words: "let x = 1", attachments: [{ id: ATT, name: "shot.png", image: true }] });
  assert.deepEqual(U.gistOf("~~~ [[pill:att:" + ATT + ":a.pdf]] [[pill:att:" + ATT2 + ":b.png]]\ncode", T), { words: "code", attachments: [{ id: ATT, name: "a.pdf", image: false }, { id: ATT2, name: "b.png", image: true }] });
  // The same file again in the block is listed once.
  assert.equal(U.gistOf("```[[pill:att:" + ATT + ":a.png]]\n[[pill:att:" + ATT + ":a.png]]\n```", T).attachments.length, 1);
  // Words first, then such a fence: the words lead, the file is counted.
  const g = U.gistOf("Look\n```[[pill:ref:thread:" + THR + "]][[pill:att:" + ATT + ":a.png]]\n```", T);
  assert.deepEqual(g, { words: "Look", attachments: [{ id: ATT, name: "a.png", image: true }] });
  assert.equal(U.carriedLabel(U.gistOf("```[[pill:att:" + ATT + ":a.png]]", T).attachments), "a.png");
});

test("the marks a token stands as while it is read never reach the words", () => {
  // One typed that names no token is dropped, as a typed U+E000 is.
  assert.equal(U.gistOf("a \uE0017\uE002 b").words, "a b");
  assert.equal(U.gistOf("a [[pill:att:" + ATT + ":x.png]] \uE0019\uE002 b").words, "a b");
  assert.equal(U.gistOf("[x\uE0010\uE002](pill-att://" + ATT + ")").attachments[0].name, "x");
});

test("a mark typed or pasted between tokens never reads as a token it does not stand for", () => {
  const T = (id) => (id === THR ? "Payments" : "");
  // A private-use paste (an icon font's glyphs) that spells the mark of a real token's place.
  assert.equal(U.gistOf("see \uE0010\uE002 and [[pill:ref:thread:" + THR + "]]", T).words, "see and Payments");
  assert.deepEqual(U.gistOf("\uE0011\uE002 [[pill:att:" + ATT + ":a.png]] [[pill:ref:thread:" + THR + "]] b", T), { words: "Payments b", attachments: [{ id: ATT, name: "a.png", image: true }] });
  // In code too, and in a carried file's name: only the token's own place reads as it.
  assert.equal(U.gistOf("`\uE0010\uE002 x` [[pill:ref:thread:" + THR + "]]", T).words, "x Payments");
  assert.equal(U.gistOf("[a\uE0010\uE002.png](pill-att://" + ATT + ") [[pill:ref:thread:" + THR + "]]", T).attachments[0].name, "a.png");
  // A typed U+E000 (where a file stood) is dropped as before.
  assert.equal(U.gistOf("a \uE000 b", T).words, "a b");
});

test("a token in a link's own words reads as its title or name there", () => {
  const T = (id) => (id === THR ? "Payments" : "");
  const THR2 = "thr_01ARZ3NDEKTSV4RRFFQ69G5FAX";
  assert.equal(U.gistOf("[see [[pill:ref:thread:" + THR + "]]](pill-ref://thread/" + THR2 + ") now", T).words, "see Payments now");
  assert.equal(U.gistOf("[in [[pill:file::src/a.ts]]](pill-file://nod_01ARZ3NDEKTSV4RRFFQ69G5FAZ/work/b.ts) ok", T).words, "in a.ts ok");
  // A label left with nothing to read: the reference's own title, the file's own name.
  assert.equal(U.gistOf("[[[pill:att:" + ATT + ":x.png]]](pill-ref://thread/" + THR + ")", T).words, "Payments");
  assert.equal(U.gistOf("[[[pill:att:" + ATT + ":x.png]]](pill-file://nod_01ARZ3NDEKTSV4RRFFQ69G5FAZ/work/b.ts)", T).words, "b.ts");
  // A picture link's words holding a reference: its name reads the reference's title.
  assert.deepEqual(U.gistOf("[shot of [[pill:ref:thread:" + THR + "]]](pill-att://" + ATT + ")", T).attachments, [{ id: ATT, name: "shot of Payments", image: false }]);
  for (const t of ["[see [[pill:ref:thread:" + THR + "]]](pill-ref://thread/" + THR2 + ")", "[[[pill:att:" + ATT + ":x.png]]](pill-ref://thread/" + THR + ")"]) assert.ok(clean(U.gistOf(t, T).words), t);
});

test("the files carried keep the order they stand in, however each was read", () => {
  const T = () => "";
  const ids = (t) => U.gistOf(t, T).attachments.map((a) => a.id);
  // A token on a fence's first line, before one in its body.
  assert.deepEqual(ids("```[[pill:att:" + ATT + ":first.png]]\n[[pill:att:" + ATT2 + ":second.png]]\n```"), [ATT, ATT2]);
  // Before a hub's link that follows the fence.
  assert.deepEqual(ids("```[[pill:att:" + ATT + ":a.png]]\n```\n[b](pill-att://" + ATT2 + ")"), [ATT, ATT2]);
  // A link, then a fence's first line, then a token in words.
  assert.deepEqual(ids("[a](pill-att://" + ATT + ")\n```[[pill:att:" + ATT2 + ":b.png]]\n```\nand [[pill:att:" + ATT3 + ":c.png]]"), [ATT, ATT2, ATT3]);
  // In a link's words, where that link stands, between what comes before and after it.
  assert.deepEqual(ids("[[pill:att:" + ATT + ":a.png]] [x [[pill:att:" + ATT2 + ":b.png]]](pill-ref://thread/" + THR + ") [[pill:att:" + ATT3 + ":c.png]]"), [ATT, ATT2, ATT3]);
  // The same file twice: once, where it first stands, by the name it has there.
  const g = U.gistOf("```[[pill:att:" + ATT + ":one.png]]\n```\n[[pill:att:" + ATT2 + ":b.png]] [[pill:att:" + ATT + ":again.png]]", T);
  assert.deepEqual(g.attachments, [{ id: ATT, name: "one.png", image: true }, { id: ATT2, name: "b.png", image: true }]);
});

// The Queued strip's one line (`plainOf`) reads the composer's tokens first too, with the shared pass: what it carries
// by its name in place, a reference by its title, else its kind's word; never a token and never an id.
const plainWith = (titles, fn) => {
  U.setTitles((id) => titles[id] ?? "");
  try {
    return fn();
  } finally {
    U.setTitles(() => "");
  }
};

test("the Queued strip: a token in inline code reads by its name or title, never as the token", () => {
  plainWith({ [THR]: "Payments" }, () => {
    assert.equal(U.plainOf("`see [[pill:att:" + ATT + ":a.png]]`"), "see a.png");
    assert.equal(U.plainOf("run `[[pill:ref:thread:" + THR + "]]` now"), "run Payments now");
    assert.equal(U.plainOf("for `[[pill:ref:outcome:" + OUT + "]]`"), "for Outcome");
    assert.equal(U.plainOf("open ``[[pill:file:nod_01ARZ3NDEKTSV4RRFFQ69G5FAZ:/work/src/Sidebar.tsx]]`` please"), "open Sidebar.tsx please");
    for (const t of ["`see [[pill:att:" + ATT + ":a.png]]`", "run `[[pill:ref:thread:" + THR + "]]` now", "`[[pill:ref:outcome:" + OUT + "]]`"]) assert.ok(clean(U.plainOf(t)), U.plainOf(t));
  });
});

test("the Queued strip: a token in a fence reads by its name or title, and one on the fence's first line leaves nothing", () => {
  plainWith({ [THR]: "Payments" }, () => {
    assert.equal(U.plainOf("```\nsee [[pill:ref:thread:" + THR + "]]\n```"), "see Payments");
    assert.equal(U.plainOf("```js\nsee [[pill:ref:outcome:" + OUT + "]]\n```"), "see Outcome");
    assert.equal(U.plainOf("Look\n```\n[[pill:att:" + ATT + ":" + SHOT + "]]\nopen [[pill:file::src/a.ts]]\n```\nafter"), `Look ${SHOT} open a.ts after`);
    // Words right after a fence stay apart from its code.
    assert.equal(U.plainOf("```\nlet x\n```\nafter"), "let x after");
    // A fence left open.
    assert.equal(U.plainOf("```\n[[pill:att:" + ATT + ":x.pdf]] y"), "x.pdf y");
    // On the fence's first line: its info string, not read for words, and nothing of the token left.
    assert.equal(U.plainOf("```[[pill:att:" + ATT + ":a.png]]\nlet x = 1\n```"), "let x = 1");
    assert.equal(U.plainOf("~~~[[pill:ref:thread:" + THR + "]]\n~~~"), "");
    for (const t of ["```\nsee [[pill:ref:thread:" + THR + "]]\n```", "```[[pill:att:" + ATT + ":a.png]]\nlet x = 1\n```", "```\n[[pill:att:" + ATT + ":x.pdf]] y"]) assert.ok(clean(U.plainOf(t)), U.plainOf(t));
  });
});

test("the Queued strip: a backtick in a name opens no code", () => {
  assert.equal(U.plainOf("[[pill:att:" + ATT + ":my`shot.png]] run `ls` now"), "my`shot.png run ls now");
  assert.equal(U.plainOf("[[pill:att:" + ATT + ":a`b.png]] and [[pill:att:" + ATT2 + ":c`d.png]]"), "a`b.png and c`d.png");
  assert.equal(U.plainOf("[[pill:att:" + ATT + ":a``b.png]] then ``code``"), "a``b.png then code");
  assert.equal(U.plainOf("fix [[pill:file::src/we`ird.ts]] with `x`"), "fix we`ird.ts with x");
  // Inside real code, a backtick in the name.
  assert.equal(U.plainOf("`see [[pill:att:" + ATT + ":a`b.png]]` ok"), "see a`b.png ok");
  for (const t of ["[[pill:att:" + ATT + ":my`shot.png]] run `ls` now", "`see [[pill:att:" + ATT + ":a`b.png]]` ok", "[[pill:att:" + ATT + ":a`b.png]] and [[pill:att:" + ATT2 + ":c`d.png]]"]) assert.ok(clean(U.plainOf(t)), U.plainOf(t));
});

test("the Queued strip: never an id, and a mark typed or pasted never reads as a token", () => {
  plainWith({ [THR]: "Payments" }, () => {
    // A file named only by its id: what it is.
    assert.equal(U.plainOf(`see [[pill:att:${ATT}:${ATT}.png]]`), "see Image");
    assert.equal(U.plainOf(`see [${ATT}](pill-att://${ATT})`), "see Attachment");
    assert.equal(U.plainOf(`see ![${ATT}](pill-att://${ATT})`), "see Image");
    // A reference whose title is not known yet: its kind's word.
    assert.equal(U.plainOf(`for [[pill:ref:outcome:${OUT}]]`), "for Outcome");
    // A typed mark between tokens.
    assert.equal(U.plainOf(`see \uE0010\uE002 and [[pill:ref:thread:${THR}]]`), "see and Payments");
    assert.equal(U.plainOf("odd \uE001 \uE000 \uE002 words"), "odd words");
    // A token in a link's address: the link's own words.
    assert.equal(U.plainOf(`[b.ts](pill-file://nod_1/[[pill:att:${ATT}:a.png]])`), "b.ts");
    // A token in a link's words.
    assert.equal(U.plainOf(`[see [[pill:ref:thread:${THR}]]](pill-ref://thread/${THR})`), "see Payments");
    for (const t of [`see [[pill:att:${ATT}:${ATT}.png]]`, `see [${ATT}](pill-att://${ATT})`, `[b.ts](pill-file://nod_1/[[pill:att:${ATT}:a.png]])`]) assert.ok(clean(U.plainOf(t)), U.plainOf(t));
  });
});

test("the Queued strip and the draft's row read tokens with one pass: the same words where nothing is carried apart", () => {
  const T = { [THR]: "Payments" };
  plainWith(T, () => {
    for (const t of ["Look at [[pill:ref:thread:" + THR + "]] now", "```\nsee [[pill:ref:thread:" + THR + "]]\n```", "fix [[pill:file::src/we`ird.ts]] with `x`", "run `[[pill:ref:outcome:" + OUT + "]]` now"]) {
      assert.equal(U.plainOf(t), U.gistOf(t, (id) => T[id] ?? "").words, J(t));
    }
  });
});

test("the Queued strip: a hub link with no title reads as its kind's word; a title holding a mark never reads as a token", () => {
  const THR2 = "thr_01ARZ3NDEKTSV4RRFFQ69G5FAX";
  plainWith({ [THR2]: "x \uE0010\uE002 y" }, () => {
    // The hub's chip for an entity with an empty title (`chip_words`): its kind's word, never blank or the id.
    assert.equal(U.plainOf(`[outcome: "" (${OUT})](pill-ref://outcome/${OUT})`), "Outcome");
    assert.equal(U.plainOf(`see [outcome: "" (${OUT})](pill-ref://outcome/${OUT}) now`), "see Outcome now");
    // A resolved title that holds a whole mark: added as it is, the mark dropped, never read as the message's token 0.
    assert.equal(U.plainOf(`see ${THR2} and [[pill:att:${ATT}:a.png]]`), "see x y and a.png");
    assert.equal(U.plainOf(`see [thread: "t" (${THR2})](pill-ref://thread/${THR2}) and [[pill:att:${ATT}:a.png]]`), "see t and a.png");
    for (const t of [`[outcome: "" (${OUT})](pill-ref://outcome/${OUT})`, `see ${THR2} and [[pill:att:${ATT}:a.png]]`]) assert.ok(clean(U.plainOf(t)), U.plainOf(t));
  });
});
