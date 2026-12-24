// Track 5: a passage quoted from a thread or a deliverable goes into the composer's words as a chip, on its own line
// where the caret stood, and goes out in place as the plain Markdown every harness reads (`> "…"`, maybe `Comment: …`,
// blank lines around it). Read back the same way for a draft kept on the device, and drawn in a sent message in the
// order it was written: quotes and the replies between them, never a quote typed inside code, and every legacy message
// (its citations all above its words) as before.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const C = await load("dictation/cite");
const M = await load("thread/composerModel");

const THR = "thr_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const q = (excerpt, comment = "") => M.quoteChip(excerpt, comment);
const shape = (v) => v.map((s) => (typeof s === "string" ? s : { type: s.type, label: s.label, comment: s.data?.comment ?? "" }));

test("a quote chip: one line of the passage, its comment on one line, written in place as a blockquote", () => {
  const chip = q("the   hub keeps\nkeys", "is that\nso?");
  assert.equal(chip.type, "quote");
  assert.equal(chip.label, "the hub keeps keys");
  assert.equal(chip.data.comment, "is that so?");
  assert.equal(M.formatChip(chip), '> "the hub keeps keys"\nComment: is that so?');
  assert.equal(M.formatChip(q("plain")), '> "plain"');
  assert.equal(q("y".repeat(3000)).label.length, 2000, "cut as an excerpt is");
});

test("quotes go out where they stand, set apart by blank lines, the replies between them", () => {
  // As `insertQuote` leaves the field: each quote on its own line, the reply typed under it.
  const value = ["Two things.\n", q("first passage", "why?"), "\nmy answer to it\n", q("second passage"), "\nand to this one"];
  const s = M.serialize(value);
  assert.equal(s.text, 'Two things.\n\n> "first passage"\nComment: why?\n\nmy answer to it\n\n> "second passage"\n\nand to this one');
  assert.deepEqual(s.refs, []);
  assert.equal(s.pending, false);
  // Read back for a draft: the same chips and words, and the same text again.
  const back = M.makeCodec().parse(s.text);
  assert.deepEqual(shape(back), shape(value));
  assert.equal(M.serialize(back).text, s.text, "round trip");
});

test("the round trip holds at the edges: a quote first, last, two together, next to a chip", () => {
  const cases = [
    [q("alone")],
    [q("first"), "\n"],
    [q("first"), "\nreply"],
    ["words\n", q("last"), "\n"],
    [q("one"), "\n", q("two"), "\n"],
    [q("a"), "\n", M.refChip("thread", THR, "Payments"), " see this"],
    ["See ", M.refChip("thread", THR, "Payments"), "\n", q("then this", "and this")],
  ];
  for (const value of cases) {
    const text = M.serialize(value).text;
    const back = M.makeCodec((_k, id) => (id === THR ? "Payments" : "")).parse(text);
    assert.deepEqual(shape(back), shape(value), JSON.stringify(text));
    assert.equal(M.serialize(back).text, text, `stable: ${JSON.stringify(text)}`);
  }
  // Glued to the words either side (a paste): still set apart on the wire.
  assert.equal(M.serialize(["before", q("x"), "after"]).text, 'before\n\n> "x"\n\nafter');
  assert.equal(M.serialize([q("x"), q("y")]).text, '> "x"\n\n> "y"');
  // A chip still uploading is never written; an empty quote neither.
  assert.equal(M.serialize([{ ...q(""), label: "" }, "words"]).text, "words");
  // A ref named after a quote is still carried.
  assert.deepEqual(M.carried(M.serialize([q("a"), "\n", M.refChip("thread", THR, "P")]).text).refs, [{ kind: "thread", id: THR }]);
});

test("a sent message reads in the order it was written: quotes anywhere, the words between them", () => {
  const text = 'Two things.\n\n> "first passage"\nComment: why?\n\nmy answer to it\n\n> "second passage"\n\nand to this one';
  assert.deepEqual(C.readInterleavedCitations(text), [
    { kind: "text", text: "Two things." },
    { kind: "cite", excerpt: "first passage", comment: "why?" },
    { kind: "text", text: "my answer to it" },
    { kind: "cite", excerpt: "second passage", comment: "" },
    { kind: "text", text: "and to this one" },
  ]);
  assert.equal(C.withoutCitations(text), "Two things.\n\nmy answer to it\n\nand to this one");
  // Last, with nothing after it.
  assert.deepEqual(C.readInterleavedCitations('words\n\n> "end"'), [
    { kind: "text", text: "words" },
    { kind: "cite", excerpt: "end", comment: "" },
  ]);
  // Words alone: one part, as written (indents and inner blank lines kept).
  assert.deepEqual(C.readInterleavedCitations("  indented\n\nsecond"), [{ kind: "text", text: "  indented\n\nsecond" }]);
  assert.deepEqual(C.readInterleavedCitations(""), []);
});

test("every legacy message (citations above its words) reads as it did", () => {
  const legacy = C.withCitations(
    [
      { id: "a", excerpt: "the hub keeps keys", comment: "is that so?" },
      { id: "b", excerpt: "second", comment: "" },
    ],
    "Please check.",
  );
  const parts = C.readInterleavedCitations(legacy);
  const old = C.readCitations(legacy);
  assert.deepEqual(parts.filter((p) => p.kind === "cite"), old.cites);
  assert.deepEqual(parts.filter((p) => p.kind === "text").map((p) => p.text), [old.rest]);
  assert.equal(parts[parts.length - 1].kind, "text", "the words after the citations");
  // And it reads into the composer as chips, then goes out the same.
  assert.equal(M.serialize(M.makeCodec().parse(legacy)).text, legacy);
});

test("a quote inside code, or one the words run into or on from, is the member's words", () => {
  const fenced = 'Look:\n\n```md\n\n> "not a citation"\n\n```\n\nok';
  assert.deepEqual(C.readInterleavedCitations(fenced), [{ kind: "text", text: fenced }]);
  assert.deepEqual(shape(M.makeCodec().parse(fenced)), [fenced]);
  const tilde = '~~~\n\n> "still code"\n\n~~~';
  assert.equal(C.citationBlocks(tilde).length, 0);
  for (const own of ['> "a quote of mine"\nand what I think', 'My words\n> "glued under them"', '> "x"\nComment: c\nmore']) {
    assert.equal(C.citationBlocks(own).length, 0, own);
    assert.deepEqual(C.readInterleavedCitations(own), [{ kind: "text", text: own }]);
  }
  // A markdown quote without the quote marks is the member's too.
  assert.equal(C.citationBlocks("> just a markdown quote").length, 0);
  // A quote's own quote marks kept.
  assert.deepEqual(C.readInterleavedCitations('> "she said "yes""'), [{ kind: "cite", excerpt: 'she said "yes"', comment: "" }]);
});

test("a quote cut, copied or dragged inside the field comes back a chip, whatever words stand right beside it", () => {
  const codec = M.makeCodec();
  // As the token input writes its clipboard and drag data: each token by the codec's `format`, in place.
  const toText = (value) => value.map((s) => (typeof s === "string" ? s : codec.format(s))).join("");
  const value = ["intro\n", q("a passage, with \"quotes\" and ünïcödé — and ]] brackets", "why?\nreally"), "\nreply"];
  const clip = toText(value);
  assert.match(clip, /^intro\n\[\[pill:quote:[A-Za-z0-9_-]+\]\]\nreply$/, "self-delimiting, nothing of the words in it");
  const back = codec.parse(clip);
  assert.deepEqual(shape(back), shape(value), JSON.stringify(clip));
  // Glued to words on both sides, and two together: still chips.
  for (const v of [["a", q("x", "c"), "b"], [q("one"), q("two")], [q("solo")]]) assert.deepEqual(shape(codec.parse(toText(v))), shape(v));
  // The wire is never the clipboard's: `serialize` still writes the Markdown.
  assert.equal(M.serialize(back).text, 'intro\n\n> "a passage, with "quotes" and ünïcödé — and ]] brackets"\nComment: why? really\n\nreply');
  // A token that does not read as a quote stays the words it is.
  assert.deepEqual(shape(codec.parse("x [[pill:quote:%%%]] y")), ["x [[pill:quote:%%%]] y"]);
  assert.deepEqual(shape(codec.parse("x [[pill:quote:e30]] y")), ["x [[pill:quote:e30]] y"], "{} has no excerpt");
  // Markdown and clipboard tokens read together in one text.
  assert.deepEqual(shape(codec.parse(`> "md"\n\nthen ${M.quoteClip(q("clip"))}`)), shape([q("md"), "\nthen ", q("clip")]));
});

test("a quote's title and labels are cut short; the excerpt itself never is", () => {
  const long = "word ".repeat(100).trim();
  assert.equal(M.shortQuote(long).length, 80);
  assert.ok(M.shortQuote(long).endsWith("\u2026"));
  assert.equal(M.shortQuote("  short\n one "), "short one");
  assert.equal(q(long).label, long);
});

test("a quote goes at the caret's end, never inside a fenced block (an unclosed one: just before it)", () => {
  const sel = (start, end = start) => ({ start, end });
  assert.equal(M.quoteOffset("hello world", sel(5)), 5);
  assert.equal(M.quoteOffset("hello world", sel(0, 5)), 5, "a selection is never typed over: its end");
  assert.equal(M.quoteOffset("hello", null), null, "no caret: the end");
  // A caret inside a closed block: after it all (the end).
  const closed = "a\n```\ncode\n```\nb";
  assert.equal(M.quoteOffset(closed, sel(closed.indexOf("code") + 2)), null);
  // A caret inside a block never closed: just before the block, never at the end (still inside it).
  const open = "intro\n```js\nlet x = 1";
  assert.equal(M.quoteOffset(open, sel(open.length)), open.indexOf("```"));
  assert.equal(M.quoteOffset(open, null), open.indexOf("```"), "no caret, an unclosed block: before it");
  // Before an unclosed block, the caret stands.
  assert.equal(M.quoteOffset(open, sel(2)), 2);
});
