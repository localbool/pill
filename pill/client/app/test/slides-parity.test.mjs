// Slides parity (Iter 1D): the presentation editor's Google Slides / PowerPoint grammar. With no page: the menu bar's
// and toolbar's own logic (`deckModel.ts`): a pixel's nudge, Arrange's align on slide and reset, the clipboard's copy
// made again as one text box with its look (one undo step on the real engine), the Text box tool's drawn box, zoom,
// Present's order, steps and counter, and the shortcuts as the menus say them. The editor's source keeps the menus in
// their familiar order, the picked shape's look in the top toolbar, a slide's own menu on its tile, and Present.
// In the app (CHROME set, the hub built): the menu bar and its menus; a picked text shape's toolbar (Bold, the font
// stepper, Center horizontally); Cmd/Ctrl+D, C and V; a drag showing a snap guide; the Text box tool drawing a box; a
// slide's context menu duplicating it; zoom; the filmstrip hidden; Present full screen from the keys; a phone's menu bar
// folded into Menus (drilled by the keys, in its own column, and by a finger's taps) and its toolbar scrolling sideways
// with no page overflow.
// With SLIDES_SHOTS=<folder>, it also takes the 4-layer gate's pictures of "Launch Review Deck.pptx": Desktop 1440×900,
// Tablet 834×1194 and Phone 390×844 (a finger), Dark and Light, a shape picked (the contextual toolbar), a menu open
// (desktop) and Present.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadMany } from "./ts.mjs";
import { asEnglish } from "./i18n-english.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const OFFICE = resolve(here, "../src/deliverables/office");
const WASM = resolve(OFFICE, "wasm/pill_office_wasm_bg.wasm");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SRC = (f) => asEnglish(readFileSync(resolve(OFFICE, f), "utf8"), { tr: "" });

const [W, JR, S, O, D] = await loadMany(["deliverables/office/wasmClient", "deliverables/office/opJournal", "deliverables/office/editSession", "deliverables/office/officeOps", "deliverables/office/deckModel"]);

const SIZE = { w: 12_192_000, h: 6_858_000 };
const B = (x, y, cx, cy) => ({ x, y, cx, cy });

// ------------------------------------------------------------------------------------------------- no page

describe("1D: the toolbar's and menus' own logic", () => {
  test("an arrow nudges a pixel's worth (Shift: ten); Alt grows by the same step, never below the floor", () => {
    assert.equal(D.EMU_PER_PX, 9525);
    const b = B(1_000_000, 1_000_000, 2_000_000, 1_000_000);
    assert.deepEqual(D.keyNudgeBounds(b, 1, 0, false), B(1_009_525, 1_000_000, 2_000_000, 1_000_000));
    assert.deepEqual(D.keyNudgeBounds(b, 0, -1, true), B(1_000_000, 904_750, 2_000_000, 1_000_000));
    assert.deepEqual(D.keyGrowBounds(b, 1, 1, false), B(1_000_000, 1_000_000, 2_009_525, 1_009_525));
    assert.equal(D.keyGrowBounds(B(0, 0, D.MIN_SHAPE_EMU, D.MIN_SHAPE_EMU), -1, -1, true).cx, D.MIN_SHAPE_EMU);
  });

  test("Arrange: align and centre on the slide, already-aligned said so; Reset finds the box as it opened", () => {
    const b = B(1_000_000, 500_000, 4_000_000, 1_000_000);
    assert.deepEqual(D.alignOnSlide(b, "left", SIZE), { ...b, x: 0 });
    assert.deepEqual(D.alignOnSlide(b, "center", SIZE), { ...b, x: (SIZE.w - 4_000_000) / 2 });
    assert.deepEqual(D.alignOnSlide(b, "right", SIZE), { ...b, x: SIZE.w - 4_000_000 });
    assert.deepEqual(D.alignOnSlide(b, "top", SIZE), { ...b, y: 0 });
    assert.deepEqual(D.alignOnSlide(b, "middle", SIZE), { ...b, y: (SIZE.h - 1_000_000) / 2 });
    assert.deepEqual(D.alignOnSlide(b, "bottom", SIZE), { ...b, y: SIZE.h - 1_000_000 });
    assert.equal(D.isAlignedOnSlide(D.alignOnSlide(b, "center", SIZE), "center", SIZE), true);
    assert.equal(D.isAlignedOnSlide(b, "center", SIZE), false);
    const slides = [{ slide_id: 256, slide_index: 0, hidden: false, shapes: [{ shape_index: 0, shape_id: 2, kind: "shape", has_text_frame: true, text: "T", bounds: b }] }];
    const opened = D.openingBounds(slides);
    assert.deepEqual(opened.get(D.shapeKeyOf(256, slides[0].shapes[0])), b);
    assert.equal(D.sameBounds(b, { ...b }), true);
    assert.equal(D.sameBounds(b, { ...b, x: b.x + 1 }), false);
  });

  test("the font stepper steps a point from what is set (else 18), within 1 to 400; a typed size is whole points", () => {
    // Step 4 P1-2: no size known (the summary never says it), no step: + on a 44pt title never writes a guessed 19pt.
    assert.equal(D.fontStep(undefined, 1), null);
    assert.equal(D.fontStep(undefined, -1), null);
    assert.equal(D.fontStep(0, 1), null);
    assert.equal(D.fontStep(44, 1), 45);
    assert.equal(D.fontStep(24, 1), 25);
    assert.equal(D.fontStep(1, -1), 1);
    assert.equal(D.fontStep(400, 1), 400);
    assert.equal(D.fontSizeOf("32"), 32);
    assert.equal(D.fontSizeOf(" 14 pt "), 14);
    assert.equal(D.fontSizeOf("13.6"), 14);
    for (const bad of ["", "abc", "0", "401", "-3"]) assert.equal(D.fontSizeOf(bad), null, bad);
    // Absolute sizes for the menu beside the box, as Google Slides offers.
    assert.ok(D.FONT_PRESETS.includes(12) && D.FONT_PRESETS.includes(44) && D.FONT_PRESETS.includes(56));
    assert.deepEqual([...D.FONT_PRESETS], [...D.FONT_PRESETS].sort((a, b) => a - b));
  });

  test("Step 4: paste takes the page's shape only while the clipboard still holds it, else the clipboard's words", () => {
    const clip = { text: "Owner: Regional leads", nonce: "n-1" };
    assert.equal(D.pasteKind(clip, "n-1", "anything"), "shape", "this copy's own mark");
    // Extra Round 1 Minor 2: another copy's mark (another deck's) is that copy's words, never this editor's older shape.
    assert.equal(D.pasteKind(clip, "n-2", "Another deck's words"), "text");
    assert.equal(D.pasteKind(clip, "", "Owner: Regional leads"), "shape", "no mark: the same words");
    // A copy with no words matches only by its mark, never a paste with no words (an image).
    assert.equal(D.pasteKind({ text: "", nonce: "n-3" }, "", ""), null);
    assert.equal(D.pasteKind({ text: "", nonce: "n-3" }, "n-3", ""), "shape");
    assert.notEqual(D.clipNonce(), D.clipNonce(), "each copy its own mark");
    assert.equal(D.pasteKind(clip, "", "Copied from elsewhere"), "text", "a newer copy from anywhere else");
    assert.equal(D.pasteKind(null, "", "Copied from elsewhere"), "text", "no copy here: a text box of the words");
    assert.equal(D.pasteKind(null, "", "   "), null);
    assert.equal(D.pasteKind(clip, "", ""), null, "an empty clipboard pastes nothing");
    assert.equal(D.SHAPE_CLIP_TYPE, "application/x-pill-shape");
  });

  test("the clipboard copies a text shape only; each paste steps 2% down and right, kept on the slide", () => {
    const text = { shape_index: 3, shape_id: 9, kind: "shape", has_text_frame: true, text: "One\r\nTwo", bounds: B(914_400, 914_400, 3_000_000, 600_000), name: "Box" };
    assert.equal(D.canClip(text), true);
    for (const no of [{ ...text, kind: "picture" }, { ...text, has_text_frame: false }, { ...text, bounds: null }, { ...text, bounds: B(0, 0, 0, 10) }, null]) assert.equal(D.canClip(no), false);
    const c = D.clipOf(text, { bold: true, fill: "3A6DB8" }, false, "n1");
    assert.deepEqual(c, { text: "One\nTwo", bounds: text.bounds, look: { bold: true, fill: "3A6DB8" }, rtl: false, name: "Box", nonce: "n1" });
    assert.deepEqual(D.pasteBounds(text.bounds, SIZE, 1), B(914_400 + 243_840, 914_400 + 137_160, 3_000_000, 600_000));
    assert.deepEqual(D.pasteBounds(text.bounds, SIZE, 2), B(914_400 + 487_680, 914_400 + 274_320, 3_000_000, 600_000));
    // At the right or bottom edge a copy goes back to the source's own line on that axis.
    assert.deepEqual(D.pasteBounds(B(SIZE.w - 1_000_000, 0, 1_000_000, 500_000), SIZE, 1), B(SIZE.w - 1_000_000, 137_160, 1_000_000, 500_000));
    assert.equal(D.nextShapeIndex({ shapes: [{ shape_index: 0 }, { shape_index: 4 }] }), 5);
    assert.equal(D.nextShapeIndex({ shapes: [] }), 0);
    // The copy is a text box where it goes, then its look on the box just added (by position), as one step.
    assert.deepEqual(D.clipOps(0, 256, 5, c, B(10.4, 20.6, 30, 40)), [
      { op: "pptx_add_text_box", slide_index: 0, slide_id: 256, x: 10, y: 21, cx: 30, cy: 40, text: "One\nTwo", rtl: false },
      { op: "pptx_set_shape_style", slide_index: 0, slide_id: 256, shape: { index: 5 }, style: { fill: "3A6DB8", text: { bold: true } } },
    ]);
    assert.equal(D.clipOps(0, 256, 5, { ...c, look: {} }, c.bounds).length, 1, "no look known: the box alone");
    assert.deepEqual(D.lookStyle({ line_width: 0, underline: false, size_pt: 24, color: "C0392B", line_color: "none" }), { line_color: "none", line_width: 0, text: { underline: false, color: "C0392B", size_pt: 24 } });
    assert.equal(D.lookStyle({}), null);
  });

  test("the Text box tool: a drag is its box, kept on the slide; a press alone makes one of the usual size", () => {
    assert.deepEqual(D.drawnBox({ x: 500, y: 900 }, { x: 100, y: 300 }, SIZE), B(100, 300, 400, 600));
    assert.deepEqual(D.drawnBox({ x: -50, y: 10 }, { x: SIZE.w + 99, y: 20 }, SIZE), B(0, 10, SIZE.w, 10));
    const big = B(1_000_000, 1_000_000, 3_000_000, 1_000_000);
    assert.deepEqual(D.insertBox(big, SIZE), big);
    const tap = D.insertBox(B(SIZE.w - 10, 2_000_000, 0, 0), SIZE);
    assert.equal(tap.cx, Math.round(SIZE.w / 3));
    assert.equal(tap.cy, Math.round(SIZE.h / 8));
    assert.equal(tap.x + tap.cx, SIZE.w, "kept on the slide");
    assert.deepEqual(D.textBoxAtOps(1, 257, B(1.2, 2.7, 300.4, 0), "Text", true), [{ op: "pptx_add_text_box", slide_index: 1, slide_id: 257, x: 1, y: 3, cx: 300, cy: 1, text: "Text", rtl: true }]);
  });

  test("zoom: presets beside Fit, a slide's width at 96 px to the inch, a step in and out from Fit's own size", () => {
    assert.deepEqual([...D.ZOOM_PRESETS], [50, 75, 100, 125, 150]);
    assert.equal(D.zoomWidthPx("fit", SIZE), null);
    assert.equal(D.zoomWidthPx(100, SIZE), 1280);
    assert.equal(D.zoomWidthPx(50, SIZE), 640);
    assert.equal(D.zoomWord("fit"), "Fit");
    assert.equal(D.zoomWord(125), "125%");
    assert.equal(D.zoomStep("fit", 1, 62), 75);
    assert.equal(D.zoomStep("fit", -1, 62), 50);
    assert.equal(D.zoomStep(100, 1), 125);
    assert.equal(D.zoomStep(150, 1), 150);
    assert.equal(D.zoomStep(50, -1), 50);
  });

  test("Present: hidden slides passed over (not the one it starts on); steps to an end card, then out", () => {
    const slides = [{ hidden: false }, { hidden: true }, { hidden: false }, { hidden: false }];
    assert.deepEqual(D.presentOrder(slides, 0), [0, 2, 3]);
    assert.deepEqual(D.presentOrder(slides, 1), [0, 1, 2, 3]);
    assert.equal(D.presentStep(0, 3, 1), 1);
    assert.equal(D.presentStep(2, 3, 1), 3, "past the last slide: the end card");
    assert.equal(D.presentStep(3, 3, 1), null, "past the end card: the show ends");
    assert.equal(D.presentStep(0, 3, -1), 0);
    assert.equal(D.presentStep(3, 3, -1), 2);
    assert.equal(D.presentCounter(2, 6), "3 / 6");
    assert.equal(D.presentCounter(6, 6), "End");
    // Step 4 Minor 9: from beginning skips a hidden first slide; a swipe turns sideways only; a tap goes on.
    assert.equal(D.firstShown([{ hidden: true }, { hidden: false }]), 1);
    assert.equal(D.firstShown([{ hidden: true }, { hidden: true }]), 0);
    assert.equal(D.showGesture(-80, 10, 40), 1);
    assert.equal(D.showGesture(80, -10, 40), -1);
    assert.equal(D.showGesture(5, 3, 40), 1, "a tap");
    assert.equal(D.showGesture(10, 120, 40), 0, "an up or down swipe does nothing");
  });

  test("shortcuts as the menus say them: the Mac's glyphs, the others' words; aria-keyshortcuts both ways", () => {
    assert.equal(D.shortcutWords("mod+shift+z", true), "⌘⇧Z");
    assert.equal(D.shortcutWords("mod+shift+z", false), "Ctrl+Shift+Z");
    assert.equal(D.shortcutWords("mod+enter", true), "⌘↩");
    assert.equal(D.shortcutWords("delete", false), "Delete");
    assert.equal(D.shortcutWords("t", false), "T");
    assert.equal(D.ariaShortcut("mod+d"), "Meta+D Control+D");
    assert.equal(D.ariaShortcut("mod+shift+enter"), "Meta+Shift+Enter Control+Shift+Enter");
    assert.equal(D.ariaShortcut("t"), "T");
  });
});

// ------------------------------------------------------------------------------------------------- the real engine

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) };
}
const KEY = { deliverableId: "del_1d", baseRevisionId: "rev_1", baseSha256: "ab".repeat(32) };

async function engine() {
  const glue = await import(pathToFileURL(resolve(OFFICE, "wasm/pill_office_wasm.js")).href);
  glue.initSync({ module: readFileSync(WASM) });
  const refusalOf = (e) => (typeof e === "object" && e && "code" in e ? new W.OfficeRefusal(e) : e);
  return {
    glue,
    engine: {
      async inspectDocument(bytes) {
        try {
          return glue.inspect_document(bytes);
        } catch (e) {
          throw refusalOf(e);
        }
      },
      async applyOperationsDetailed(bytes, batch) {
        try {
          return glue.apply_operations_detailed(bytes, J(batch));
        } catch (e) {
          throw refusalOf(e);
        }
      },
    },
  };
}

/** "Launch Review Deck.pptx" as the showcase seeds it: six slides from the title slide, plus a text box on the first. */
function launchDeck(glue) {
  const apply = (b, ops) => glue.apply_operations(b, J(ops));
  let b = glue.create_blank("pptx");
  const shapes = glue.inspect_document(b).deck.slides[0].shapes.filter((x) => x.has_text_frame);
  const [title, sub] = [shapes[0]?.shape_index, shapes[1]?.shape_index];
  const slides = [
    ["Launch review", "Q4, the Gulf first"],
    ["Where we stand", "Revenue up 18% on the quarter\nEight regions on one calendar\nCollections down to 71 days"],
    ["Three steps to launch", "Price: four plans, not eleven\nPartners: one in each new region\nPeople: seven roles from November"],
    ["What it costs", "Maghreb: 18,000 for the year\nMoved from the Levant: 2,000\nContingency held at 5%"],
    ["Risks", "The exchange rate, held at 3.67\nTwo renewals due in December\nSupplier lead times through winter"],
    ["What we ask", "Approve the Maghreb line\nMove 2,000 from the Levant\nOpen hiring in November"],
  ];
  const ops = [];
  for (let i = 1; i < slides.length; i++) ops.push({ op: "pptx_duplicate_slide", slide_index: i - 1 });
  b = apply(b, ops);
  const words = [];
  slides.forEach(([t, s], i) => {
    if (title !== undefined) words.push({ op: "pptx_replace_shape_text", slide_index: i, shape: { index: title }, new_text: t });
    if (sub !== undefined) words.push({ op: "pptx_replace_shape_text", slide_index: i, shape: { index: sub }, new_text: s });
  });
  words.push({ op: "pptx_add_text_box", slide_index: 0, x: 914_400, y: 5_486_400, cx: 3_200_400, cy: 548_640, text: "Owner: Regional leads" });
  b = apply(b, words);
  return Buffer.from(b);
}

describe("1D: the clipboard and Arrange on the real engine (prebuilt pill-office-wasm)", { skip: existsSync(WASM) ? false : "no prebuilt pill-office-wasm in the tree" }, () => {
  test("a duplicate is one undo step: a text box with the same words, offset, with the look this editor set", async () => {
    const { glue, engine: e } = await engine();
    const { session } = await S.OfficeEditSession.open(launchDeck(glue), e, new JR.OpJournal(KEY, memoryStorage()));
    const deck0 = session.view.inspection.deck;
    const s0 = deck0.slides[0];
    const box = s0.shapes.find((x) => x.text === "Owner: Regional leads");
    const clip = D.clipOf(box, { bold: true, fill: "E0A526", size_pt: 24 }, false);
    const at = D.pasteBounds(clip.bounds, D.slideSize(deck0), 1);
    const r = await session.stage({ label: "Duplicate shape", ops: D.clipOps(0, s0.slide_id, D.nextShapeIndex(s0), clip, at) });
    assert.equal(r.ok, true, r.message);
    const s1 = session.view.inspection.deck.slides[0];
    assert.equal(s1.shapes.length, s0.shapes.length + 1);
    const copy = s1.shapes.find((x) => x.text === "Owner: Regional leads" && x.shape_id !== box.shape_id);
    assert.ok(copy, "the copy is on the slide");
    assert.deepEqual(copy.bounds, at);
    assert.equal(session.state.staged, 1, "one undo step");
    await session.undo();
    assert.equal(session.view.inspection.deck.slides[0].shapes.length, s0.shapes.length, "undone in one");
  });

  test("Center horizontally and Reset are plain transforms the engine takes", async () => {
    const { glue, engine: e } = await engine();
    const { session } = await S.OfficeEditSession.open(launchDeck(glue), e, new JR.OpJournal({ ...KEY, deliverableId: "arr" }, memoryStorage()));
    const deck0 = session.view.inspection.deck;
    const s0 = deck0.slides[0];
    const box = s0.shapes.find((x) => x.text === "Owner: Regional leads");
    const size = D.slideSize(deck0);
    const centred = D.alignOnSlide(box.bounds, "center", size);
    let r = await session.stage({ label: "Move shape", ops: O.shapeTransformOps(0, s0.slide_id, O.shapeById(box.shape_id, box.shape_index), box.bounds, centred) });
    assert.equal(r.ok, true, r.message);
    const moved = session.view.inspection.deck.slides[0].shapes.find((x) => x.shape_id === box.shape_id);
    assert.equal(D.isAlignedOnSlide(moved.bounds, "center", size), true);
    const opened = D.openingBounds(deck0.slides).get(D.shapeKeyOf(s0.slide_id, box));
    r = await session.stage({ label: "Move shape", ops: O.shapeTransformOps(0, s0.slide_id, O.shapeById(box.shape_id, box.shape_index), moved.bounds, opened) });
    assert.equal(r.ok, true, r.message);
    assert.deepEqual(session.view.inspection.deck.slides[0].shapes.find((x) => x.shape_id === box.shape_id).bounds, box.bounds);
  });

  test("the filmstrip redraws what an edit changed and no more: one slide's words move its key alone; a swap moves the two that swapped", async () => {
    const { glue, engine: e } = await engine();
    const { session } = await S.OfficeEditSession.open(launchDeck(glue), e, new JR.OpJournal({ ...KEY, deliverableId: "thumbs" }, memoryStorage()));
    const keys = () => D.thumbKeys(session.view.inspection.targets.slides, session.baseHash);
    const k0 = keys();
    const ids = session.view.inspection.deck.slides.map((s) => s.slide_id);
    assert.equal(k0.size, 6, "every slide of the deck is keyed");
    const moved = (a, b) => ids.filter((id) => a.get(id) !== b.get(id));

    const s2 = session.view.inspection.deck.slides[2];
    const title = s2.shapes.find((x) => x.text === "Three steps to launch");
    let r = await session.stage({ label: "Edit text", ops: [{ op: "pptx_replace_shape_text", slide_index: 2, shape: { index: title.shape_index }, new_text: "Two steps to launch" }] });
    assert.equal(r.ok, true, r.message);
    const k1 = keys();
    assert.deepEqual(moved(k0, k1), [s2.slide_id], "the edited slide alone is drawn again");

    r = await session.stage({ label: "Move slide", ops: [{ op: "pptx_reorder_slides", slide_ids: [ids[1], ids[0], ...ids.slice(2)] }] });
    assert.equal(r.ok, true, r.message);
    assert.deepEqual(moved(k1, keys()), [ids[0], ids[1]], "the two slides that swapped places are drawn again (their numbers)");
    const k2 = keys();
    assert.deepEqual(ids.slice(2).filter((id) => k1.get(id) !== k2.get(id)), [], "every slide that kept its place keeps its picture");
  });

  test("a text box drawn with the tool lands where it was drawn", async () => {
    const { glue, engine: e } = await engine();
    const { session } = await S.OfficeEditSession.open(launchDeck(glue), e, new JR.OpJournal({ ...KEY, deliverableId: "draw" }, memoryStorage()));
    const s = session.view.inspection.deck.slides[1];
    const box = D.insertBox(D.drawnBox({ x: 1_000_000, y: 1_000_000 }, { x: 5_000_000, y: 2_000_000 }, SIZE), SIZE);
    const r = await session.stage({ label: "Add text box", ops: D.textBoxAtOps(1, s.slide_id, box, "Text", false) });
    assert.equal(r.ok, true, r.message);
    const added = session.view.inspection.deck.slides[1].shapes.find((x) => x.text === "Text");
    assert.deepEqual(added.bounds, box);
  });
});

// ------------------------------------------------------------------------------------------------- the source

describe("1D: the editor's source and CSS keep the Slides grammar", () => {
  const src = SRC("PresentationEditor.tsx");
  const css = SRC("slides-parity.css");

  test("the menu bar: File · Edit · View · Insert · Format · Slide · Arrange, in that order, one ui-sdk Menubar", () => {
    assert.match(src, /import \{ Menubar \} from "@ui-sdk\/solid\/menubar";/);
    assert.match(src, /<Menubar class="dlv-sp-menubar" aria-label="Menu bar" data-scroll-x>/);
    const order = [...src.matchAll(/<MenuTrigger class="dlv-sp-menu-t">(\w+)<\/MenuTrigger>/g)].map((m) => m[1]);
    assert.deepEqual(order, ["File", "Edit", "View", "Insert", "Format", "Slide", "Arrange"]);
    for (const [value, words] of [
      ["download", "Download"],
      ["undo", "Undo"],
      ["redo", "Redo"],
      ["cut", "Cut"],
      ["copy", "Copy"],
      ["paste", "Paste"],
      ["dup-shape", "Duplicate"],
      ["present", "Present"],
      ["text-box", "Text box"],
      ["slide-dup", "Duplicate slide"],
      ["align:center", "Center horizontally"],
      ["align:middle", "Center vertically"],
      ["reset", "Reset size and position"],
    ])
      assert.match(src, new RegExp(`mi\\("${value.replace(/[:]/g, "\\:")}", "${words}"`), `${value}: ${words}`);
    // A View toggle closes its menu, as in Google Slides (ui-sdk keeps a checkbox item's menu open unless told).
    assert.equal(src.split('<MenuCheckboxItem class="mi dlv-sp-mi" closeOnSelect ').length - 1, 4);
    for (const k of ["Filmstrip", "Speaker notes", "Snap guides", "Format options"]) assert.match(src, new RegExp(`<MenuCheckboxItem[^\\n]*>\\s*${k}\\s*</MenuCheckboxItem>`), k);
    // Shortcuts said at each item's end, Mac or not, and to a screen reader.
    assert.match(src, /aria-keyshortcuts=\{keys \? ariaShortcut\(keys\) : undefined\}/);
    assert.match(src, /shortcutWords\(keys!, MAC\)/);
  });

  test("a picked shape's look is in the top toolbar, not only the side panel", () => {
    for (const label of ["Fill color", "Border color", "Border weight", "Decrease font size", "Increase font size", "Font sizes", "Text color", "Center horizontally", "Center vertically", "Delete shape", "Select", "Text box"])
      assert.ok(src.includes(`label="${label}"`) || src.includes(`"${label}"`), label);
    // Step 4 V2: Undo and Redo stay in the surface's bar, the Edit menu and the keys; the toolbar repeats neither.
    assert.doesNotMatch(src, /<IconTool icon="i-(undo|redo)"/);
    // Step 4 P1-2: the stepper steps only from a known size; the box is empty when it is not known.
    assert.match(src, /const canStepFont = \(\) => can\("textStyleable"\) && typeof knownSize\(\) === "number";/);
    assert.match(src, /value=\{knownSize\(\) \? String\(knownSize\(\)\) : ""\}/);
    assert.doesNotMatch(src, /placeholder="18"/);
    // Step 4 Minor 4: state in menus is a mark, never words in the item.
    assert.doesNotMatch(src, /, shown|, on`|, on"/);
    assert.match(src, /<Show when=\{toolShape\(\)\}>/);
    assert.match(src, /class="dlv-tool dlv-sp-present-btn"/);
    // The side panel is Format options, toggled from View; B/I/U and the size are no longer repeated in it.
    assert.match(src, /aria-label="Format options"/);
    assert.doesNotMatch(src, /class="dlv-input dlv-od-size"/);
    // One Duplicate slide and one Delete slide tool still (the menus say them as items, not tools).
    for (const label of ["Duplicate slide", "Delete slide"]) assert.equal(src.split(`label="${label}"`).length - 1, 1, label);
  });

  test("keys: Cmd/Ctrl+C, X, V, D, B, I, U and Enter; V and T pick the tool; arrows by the pixel; Escape puts the tool down", () => {
    for (const k of ['k === "d"', 'k === "enter"', 'k === "z" || k === "y"']) assert.ok(src.includes(k), k);
    // Step 4 P2-4: copy, cut and paste are the clipboard's own events, so words copied anywhere else still paste.
    assert.match(src, /onCopy=\{\(e\) => onCopy\(e, false\)\} onCut=\{\(e\) => onCopy\(e, true\)\} onPaste=\{onPaste\}/);
    // Extra Round 1 P1-A: iPad and iPhone send no clipboard events for a picked shape: ⌘C, ⌘X, ⌘V from the keys there.
    assert.match(src, /if \(isAppleTouch\(\) && !e\.shiftKey && \(k === "c" \|\| k === "x" \|\| k === "v"\)\) \{/);
    // Extra Round 1 Minor 1: while a show is on, no key reaches the editor behind it.
    assert.match(src, /const onKey = \(e: KeyboardEvent\) => \{\s*\/\/[^\n]*\n\s*if \(untrack\(show\)\) return;/);
    // Step 4 P2-1: a key a menu took (Escape, typeahead) never reaches the canvas, portaled menus included.
    assert.match(src, /if \(\(e\.target as HTMLElement \| null\)\?\.closest\?\.\('\[role="menubar"\],\[role="menu"\]'\)\) return;/);
    // T and V never switch the tool from a menu's own button (its menu's letters).
    assert.match(src, /&& !\(e\.target as HTMLElement \| null\)\?\.closest\?\.\("\[aria-haspopup\]"\)\) \{/);
    // Step 4 P2-3: Undo and Redo in flight hold Paste and Duplicate back.
    assert.match(src, /const idle = \(\) => !props\.api\.busy\(\) && !historyBusy\(\) && historyNow === 0;/);
    // Escape lets the pick go only from the picked shape (or the editor itself), never from a toolbar's menu button.
    assert.match(src, /\} else if \(sel\(\) && onPicked\(e\.target\)\) \{/);
    assert.match(src, /FORMAT_KEYS: Readonly<Record<string, Format>> = \{ b: "bold", i: "italic", u: "underline" \}/);
    assert.match(src, /setMode\(e\.key\.toLowerCase\(\) === "t" \? "text" : "select"\)/);
    assert.match(src, /if \(e\.altKey\) keyGrow\(arrow\[0\], arrow\[1\], e\.shiftKey\);\s*else keyMove\(arrow\[0\], arrow\[1\], e\.shiftKey\);/);
    assert.match(src, /if \(draw \|\| mode\(\) === "text"\) \{/);
    // Snap guides off from View as Alt holds them off.
    assert.match(src, /const free = e\.altKey \|\| !snapOn\(\);/);
  });

  test("a slide's own menu opens on its tile; Present is a full-screen dialog always in the page", () => {
    assert.match(src, /<MenuContextTrigger class="dlv-sp-ctx" payload=\{s\.slide_id\} disabled=\{!editable\(\)\}>/);
    assert.match(src, /onPayloadChange=\{\(p: unknown\) => setCtxSlide\(typeof p === "number" \? p : null\)\}/);
    for (const v of ["slide-dup:ctx", "slide-up:ctx", "slide-down:ctx", "slide-del:ctx"]) assert.ok(src.includes(`mi("${v}"`), v);
    // Step 4 P1-1: the host is always in the page but never a dialog; the modal dialog exists only while a show is on.
    assert.match(src, /<div\s+class="dlv-sp-show"\s+data-open=/);
    assert.match(src, /<Show when=\{show\(\)\}>\s*\{\(sh\) => \(\s*<div class="dlv-sp-show-dlg" role="dialog" aria-modal="true" aria-label="Slideshow"/);
    assert.equal(src.split('aria-modal="true"').length - 1, 1, "one modal, inside the show");
    // Step 4 P2-2 and Minors 2, 3: focus comes back once full screen lets go; the page is inert behind the show.
    assert.match(src, /void document\.exitFullscreen\(\)\.then\(focusBack, focusBack\);/);
    assert.match(src, /unInert = el \? inertAround\(el\) : null;/);
    assert.match(src, /if \(!untrack\(show\) \|\| !showAsked\) void document\.exitFullscreen\(\)/);
    // A late grant (the last show's) never goes to a show that did not ask for full screen: the fallback stays a window.
    assert.match(src, /showAsked = !!el && typeof el\.requestFullscreen === "function" && !document\.fullscreenElement;/);
    assert.match(src, /el\.requestFullscreen\(\{ navigationUI: "hide" \}\)/);
    assert.match(src, /presentCounter\(sh\(\)\.at, sh\(\)\.order\.length\)/);
    assert.match(src, /window\.addEventListener\("keydown", onShowKey, true\);/);
    // Leaving full screen ends only a show that was full screen (a show started again never ends on the last one's exit).
    assert.match(src, /if \(showFull && untrack\(show\) && !document\.fullscreenElement\) exitShow\(\);/);
    // Drawn from the engine as data: addresses, like every other picture here.
    assert.doesNotMatch(src, /createObjectURL/);
  });

  test("the CSS: a scrolling menu bar, the show on black over everything, a finger's reach on coarse pointers", () => {
    assert.match(css, /\.dlv-office-deck \.dlv-sp-menubar\{display:flex;flex:none;flex-wrap:nowrap;[^}]*overflow-x:auto;/);
    assert.match(css, /\.dlv-sp-show\{display:none\}/);
    assert.match(css, /\.dlv-sp-show\[data-open=true\]\{position:fixed;inset:0;[^}]*background:#000;/);
    assert.match(css, /\.dlv-od-stage\[data-zoom\]\{place-items:start;overflow:auto\}/);
    assert.match(css, /\.dlv-office-deck \.dlv-od-body\[data-film=off\]\{grid-template-columns:minmax\(0,1fr\);grid-template-rows:minmax\(0,1fr\)\}/);
    assert.match(css, /@media \(pointer:coarse\)\{[\s\S]*\.dlv-sp-swatch\{width:44px;height:44px\}/);
    assert.match(css, /@media \(prefers-reduced-motion:reduce\)\{\.dlv-sp-show-bar\{transition:none\}\}/);
    // Step 4 V1: the show's icons are drawn by its own rule (it is outside the surface): sized, stroked, never filled.
    assert.match(css, /\.dlv-sp-show-btn svg\{display:block;width:18px;height:18px;flex:none;fill:none;stroke:currentColor;/);
    // Step 4 P2-5 gave the menu bar's words a finger's size; under a finger the bar is folded into Menus since Iter 1.6,
    // so nothing sizes them there (office-menu-bars.test.mjs holds it for all three bars).
    assert.doesNotMatch(css, /@media \(pointer:coarse\)\{[^@]*\.dlv-sp-menu-t\{/);
    assert.match(src, /import "\.\/slides-parity\.css";/);
  });
});

// ------------------------------------------------------------------------------------------------- in the app

const HUB_BIN = resolve(here, "../../../target/release/pill-hub");
const browserSkip = !process.env.CHROME ? "CHROME is not set" : !existsSync(HUB_BIN) ? "no release pill-hub" : !existsSync(WASM) ? "no prebuilt pill-office-wasm" : false;
const SHOTS = process.env.SLIDES_SHOTS ? resolve(process.env.SLIDES_SHOTS) : null;

describe("1D: Slides parity in the app", { skip: browserSkip }, () => {
  test("menus, contextual toolbar, clipboard, snap guide, Text box tool, slide menu, zoom, filmstrip, Present; a phone's Menus and rows", { timeout: 600_000 }, async (t) => {
    const { openApp } = await import("./browser.mjs");
    const { cmd, registerKept, rows } = await import("./deliverables-seed.mjs");
    const { glue } = await engine();
    const bytes = launchDeck(glue);
    const app = await openApp({ width: 1440, height: 900, signal: t.signal });
    try {
      const project = rows(app.hub, "project")[0]?.id ?? null;
      const title = `Slides ${Date.now().toString(36)}`;
      cmd(app.hub, "thread.create", { project, title, harness: "claude-code" });
      const thread = rows(app.hub, "thread").find((t) => t.title === title)?.id;
      const id = registerKept(app.hub, { project, thread, name: "Launch Review Deck.pptx", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", bytes });
      const MAIN = "section.dlv:not([data-placement=inline])";
      const Q = (sel) => J(`${MAIN} ${sel}`);
      const open = async () => {
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "deliverable", id: ${J(id)} } })`);
        await app.until(`!!document.querySelector(${Q(".dlv-office-deck .dlv-od-pick img")})`, 30_000);
        await app.until(`document.querySelectorAll(${Q(".dlv-od-hit")}).length >= 1`, 15_000);
        await sleep(400);
      };
      const until = (expr, ms = 10_000) => app.until(expr, ms);
      const mouse = (type, x, y, extra = {}) => app.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, ...extra });
      const click = async (x, y) => {
        await mouse("mousePressed", x, y);
        await mouse("mouseReleased", x, y);
      };
      const key = (k, code, vk, modifiers = 0) =>
        app.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk, modifiers }).then(() => app.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, modifiers }));
      const CTRL = 2;
      const META = 4;
      const SHIFT = 8;
      const center = (sel) => app.run(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      const deck = glue.inspect_document(bytes).deck;
      const s0 = deck.slides[0];
      const ownerKey = D.shapeKeyOf(s0.slide_id, s0.shapes.find((x) => x.text === "Owner: Regional leads"));
      const HIT = (k) => `${MAIN} .dlv-od-hit[data-shape="${k}"]`;
      const geo = (k) => app.run(`(() => { const e = document.querySelector(${J(HIT(k))}); return e ? { left: parseFloat(e.style.left), top: parseFloat(e.style.top), width: parseFloat(e.style.width) } : null; })()`);
      const hits = () => app.run(`document.querySelectorAll(${Q(".dlv-od-hit")}).length`);
      const openMenuItems = () => app.run(`[...document.querySelectorAll('[role=menu]')].filter((m) => m.getClientRects().length > 0).flatMap((m) => [...m.querySelectorAll('[role^=menuitem]')].map((i) => i.textContent.trim()))`);
      const chooseItem = (startsWith) =>
        app.run(`(() => { const i = [...document.querySelectorAll('[role=menu] [role^=menuitem]')].find((x) => x.getClientRects().length > 0 && x.textContent.trim().startsWith(${J(startsWith)})); if (!i) return false; i.click(); return true; })()`);
      const pick = async (k) => {
        await app.run(`(document.querySelector(${J(HIT(k))}).click(), document.querySelector(${J(HIT(k))}).focus(), true)`);
        await until(`!!document.querySelector(${Q(".dlv-od-sel")}) && document.activeElement?.dataset?.shape === ${J(k)}`);
      };

      await open();

      // The menu bar: seven menus in order; File opens its items.
      const menus = await app.run(`[...document.querySelectorAll(${Q(".dlv-sp-menubar .dlv-sp-menu-t")})].map((b) => b.textContent.trim())`);
      assert.deepEqual(menus, ["File", "Edit", "View", "Insert", "Format", "Slide", "Arrange"]);
      assert.equal(await app.run(`document.querySelector(${Q(".dlv-sp-menubar")}).getAttribute("role")`), "menubar");
      let c = await center(`${MAIN} .dlv-sp-menubar .dlv-sp-menu-t`);
      // P1-1: a mounted deck holds no hidden modal (what PinFrame and ThreadLayout look for before an Escape).
      assert.equal(await app.run(`document.querySelectorAll('[role="dialog"][aria-modal="true"]').length`), 0, "no modal while no show is on");
      await click(c.x, c.y);
      await until(`[...document.querySelectorAll('[role=menu]')].some((m) => m.getClientRects().length > 0)`);
      const file = await openMenuItems();
      assert.ok(file.some((t) => t.startsWith("Download")), "Download");
      for (const w of ["Save revision", "Discard edits"]) assert.ok(!file.some((t) => t.startsWith(w)), `no ${w}: every edit saves itself`);
      await key("Escape", "Escape", 27);
      await until(`![...document.querySelectorAll('[role=menu]')].some((m) => m.getClientRects().length > 0)`);

      // A picked text shape: its look in the top toolbar.
      await pick(ownerKey);
      const tools = await app.run(`[...document.querySelectorAll(${Q(".dlv-sp-toolbar [aria-label]")})].map((b) => b.getAttribute("aria-label"))`);
      for (const t of ["Fill color", "Border color", "Border weight", "Decrease font size", "Font size", "Increase font size", "Bold", "Italic", "Underline", "Text color", "Center horizontally", "Center vertically", "Delete shape"]) assert.ok(tools.includes(t), t);
      // Its size is not known (the deck's summary never says it): an empty box, − and + held back (P1-2).
      const font0 = await app.run(`({ v: document.querySelector(${Q(".dlv-sp-font-input")}).value, up: document.querySelector(${Q('.dlv-sp-toolbar button[aria-label="Increase font size"]')}).disabled, down: document.querySelector(${Q('.dlv-sp-toolbar button[aria-label="Decrease font size"]')}).disabled })`);
      assert.deepEqual(font0, { v: "", up: true, down: true });
      // Bold pressed; 24 pt from the size menu, then + steps from it; centred across.
      await app.run(`(document.querySelector(${Q('.dlv-sp-toolbar button[aria-label="Bold"]')}).click(), true)`);
      await until(`document.querySelector(${Q('.dlv-sp-toolbar button[aria-label="Bold"]')})?.getAttribute("aria-pressed") === "true"`);
      c = await center(`${MAIN} .dlv-sp-font-menu`);
      await click(c.x, c.y);
      await until(`[...document.querySelectorAll('[role=menu]')].some((m) => m.getClientRects().length > 0)`);
      assert.ok(await chooseItem("24 pt"));
      await until(`document.querySelector(${Q('.dlv-sp-font-input')})?.value === "24"`);
      await app.run(`(document.querySelector(${Q('.dlv-sp-toolbar button[aria-label="Increase font size"]')}).click(), true)`);
      await until(`document.querySelector(${Q('.dlv-sp-font-input')})?.value === "25"`);
      await app.run(`(document.querySelector(${Q('.dlv-sp-toolbar button[aria-label="Center horizontally"]')}).click(), true)`);
      await until(`(() => { const e = document.querySelector(${J(HIT(ownerKey))}); return e && Math.abs(parseFloat(e.style.left) + parseFloat(e.style.width) / 2 - 50) < 0.05; })()`);
      // Cmd/Ctrl+Z four times: back as it opened.
      for (let i = 0; i < 4; i++) {
        await app.run(`(document.querySelector(${J(HIT(ownerKey))}).focus(), true)`);
        await key("z", "KeyZ", 90, CTRL);
        await sleep(250);
      }
      const g0 = await geo(ownerKey);
      assert.ok(g0.left < 10, "undone back to its place");

      // Ctrl+D duplicates (offset 2%, picked); Ctrl+C, Ctrl+V pastes another; each undone in one.
      const n0 = await hits();
      await pick(ownerKey);
      await key("d", "KeyD", 68, CTRL);
      await until(`document.querySelectorAll(${Q(".dlv-od-hit")}).length === ${n0 + 1}`);
      const dup = await app.run(`(() => { const e = document.querySelector(${Q(".dlv-od-hit.is-selected")}); return e ? { key: e.dataset.shape, left: parseFloat(e.style.left), top: parseFloat(e.style.top) } : null; })()`);
      assert.ok(dup && dup.key !== ownerKey, "the copy is picked");
      assert.ok(Math.abs(dup.left - g0.left - 2) < 0.05 && Math.abs(dup.top - g0.top - 2) < 0.05, `offset 2% (${dup.left - g0.left}, ${dup.top - g0.top})`);
      await key("z", "KeyZ", 90, CTRL);
      await until(`document.querySelectorAll(${Q(".dlv-od-hit")}).length === ${n0}`);
      // Copy and paste are the clipboard's own events (P2-4): a copy puts the words and a marker on it; a paste with
      // them makes the shape again; a paste of words copied anywhere else makes a text box of them.
      await pick(ownerKey);
      const copied = await app.run(`(() => { const dt = new DataTransfer(); document.activeElement.dispatchEvent(new ClipboardEvent("copy", { clipboardData: dt, bubbles: true, cancelable: true })); window.__dt = dt; return { text: dt.getData("text/plain"), marker: dt.getData("application/x-pill-shape") }; })()`);
      assert.equal(copied.text, "Owner: Regional leads");
      assert.ok(copied.marker.length >= 8 && copied.marker !== "1", "this copy's own mark");
      await app.run(`(document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData: window.__dt, bubbles: true, cancelable: true })), true)`);
      await until(`document.querySelectorAll(${Q(".dlv-od-hit")}).length === ${n0 + 1}`);
      await key("z", "KeyZ", 90, CTRL);
      await until(`document.querySelectorAll(${Q(".dlv-od-hit")}).length === ${n0}`);
      await app.run(`(() => { const dt = new DataTransfer(); dt.setData("text/plain", "Copied from elsewhere"); document.querySelector(${Q(".dlv-office-deck")}).focus(); document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true })); return true; })()`);
      await until(`[...document.querySelectorAll(${Q(".dlv-od-hit")})].length === ${n0 + 1}`);
      await key("z", "KeyZ", 90, CTRL);
      await until(`document.querySelectorAll(${Q(".dlv-od-hit")}).length === ${n0}`);
      // Real Ctrl+C and Ctrl+V presses: the browser's own copy and paste events, sent where it sends them.
      await pick(ownerKey);
      await key("c", "KeyC", 67, CTRL);
      await key("v", "KeyV", 86, CTRL);
      await until(`document.querySelectorAll(${Q(".dlv-od-hit")}).length === ${n0 + 1}`);
      await key("z", "KeyZ", 90, CTRL);
      await until(`document.querySelectorAll(${Q(".dlv-od-hit")}).length === ${n0}`);
      // An iPad with a keyboard (P1-A): no clipboard event for a picked shape there, so ⌘C and ⌘V come from the keys.
      await app.run(`(Object.defineProperty(navigator, "userAgent", { configurable: true, get: () => "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1" }), true)`);
      await pick(ownerKey);
      await key("c", "KeyC", 67, META);
      await key("v", "KeyV", 86, META);
      await until(`document.querySelectorAll(${Q(".dlv-od-hit")}).length === ${n0 + 1}`);
      await key("z", "KeyZ", 90, META);
      await until(`document.querySelectorAll(${Q(".dlv-od-hit")}).length === ${n0}`);
      await app.run(`(delete navigator.userAgent, true)`);
      // Escape in an open menu closes the menu and keeps the pick (P2-1).
      await pick(ownerKey);
      c = await center(`${MAIN} .dlv-sp-toolbar button[aria-label="Fill color"]`);
      await click(c.x, c.y);
      await until(`[...document.querySelectorAll('[role=menu]')].some((m) => m.getClientRects().length > 0)`);
      await key("Escape", "Escape", 27);
      await until(`![...document.querySelectorAll('[role=menu]')].some((m) => m.getClientRects().length > 0)`);
      await sleep(200);
      assert.equal(await app.run(`!!document.querySelector(${Q(".dlv-od-sel")})`), true, "the shape stays picked");

      // A drag towards the slide's centre shows a snap guide; Alt holds it off.
      await pick(ownerKey);
      const slideBox = await app.run(`(() => { const r = document.querySelector(${Q(".dlv-od-slide")}).getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; })()`);
      const g1 = await geo(ownerKey);
      const from = await center(HIT(ownerKey));
      // The box's centre dropped 2px right of the slide's: within the snap's reach (1% of the slide).
      assert.ok(g1, "the box is on the canvas");
      const toX = slideBox.left + slideBox.width / 2 + 2;
      let guides = -1;
      await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from.x, y: from.y });
      await mouse("mousePressed", from.x, from.y);
      for (let i = 1; i <= 12; i++) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from.x + ((toX - from.x) * i) / 12, y: from.y, button: "left", buttons: 1 });
      guides = await app.run(`document.querySelectorAll(${Q(".dlv-od-guide.is-v")}).length`);
      await key("Escape", "Escape", 27);
      await mouse("mouseReleased", toX, from.y);
      assert.equal(guides, 1, "a vertical guide on the slide's centre while dragging");
      await sleep(300);

      // The Text box tool: T, then a drag on the slide draws a box that opens for typing; Escape, then undone.
      await app.run(`(document.querySelector(${Q(".dlv-office-deck")}).focus(), true)`);
      await key("Escape", "Escape", 27);
      await key("t", "KeyT", 84);
      await until(`document.querySelector(${Q(".dlv-od-slide")})?.dataset.tool === "text"`);
      const n1 = await hits();
      const a = { x: slideBox.left + slideBox.width * 0.55, y: slideBox.top + slideBox.height * 0.2 };
      const b = { x: slideBox.left + slideBox.width * 0.85, y: slideBox.top + slideBox.height * 0.35 };
      await mouse("mousePressed", a.x, a.y);
      for (let i = 1; i <= 6; i++) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: a.x + ((b.x - a.x) * i) / 6, y: a.y + ((b.y - a.y) * i) / 6, button: "left", buttons: 1 });
      await mouse("mouseReleased", b.x, b.y);
      await until(`document.querySelectorAll(${Q(".dlv-od-hit")}).length === ${n1 + 1} && document.activeElement?.matches?.(".dlv-od-edit")`);
      assert.equal(await app.run(`document.querySelector(${Q(".dlv-od-slide")})?.dataset.tool ?? null`), null, "back to Select");
      await key("Escape", "Escape", 27);
      await app.run(`(document.querySelector(${Q(".dlv-office-deck")}).focus(), true)`);
      await key("z", "KeyZ", 90, CTRL);
      await until(`document.querySelectorAll(${Q(".dlv-od-hit")}).length === ${n1}`);

      // A slide's own menu: right click on the second tile, Duplicate slide; undone.
      const tiles0 = await app.run(`document.querySelectorAll(${Q(".dlv-od-film > li")}).length`);
      c = await center(`${MAIN} .dlv-od-film > li:nth-child(2) .dlv-film`);
      await app.send("Input.dispatchMouseEvent", { type: "mousePressed", x: c.x, y: c.y, button: "right", buttons: 2, clickCount: 1 });
      await app.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: c.x, y: c.y, button: "right", buttons: 0, clickCount: 1 });
      await until(`[...document.querySelectorAll('[role=menu]')].some((m) => m.getClientRects().length > 0)`);
      const ctx = await openMenuItems();
      for (const w of ["Duplicate slide", "Delete slide"]) assert.ok(ctx.some((t) => t.startsWith(w)), w);
      assert.ok(await chooseItem("Duplicate slide"));
      await until(`document.querySelectorAll(${Q(".dlv-od-film > li")}).length === ${tiles0 + 1}`);
      await app.run(`(document.querySelector(${Q(".dlv-office-deck")}).focus(), true)`);
      await key("z", "KeyZ", 90, CTRL);
      await until(`document.querySelectorAll(${Q(".dlv-od-film > li")}).length === ${tiles0}`);

      // Zoom 100%: the slide 1280px wide, the stage scrolling; back to Fit.
      c = await center(`${MAIN} .dlv-sp-zoom`);
      await click(c.x, c.y);
      await until(`[...document.querySelectorAll('[role=menu]')].some((m) => m.getClientRects().length > 0)`);
      assert.ok(await chooseItem("100%"));
      await until(`document.querySelector(${Q(".dlv-od-stage")})?.dataset.zoom === "100" && Math.abs(document.querySelector(${Q(".dlv-od-slide")}).getBoundingClientRect().width - 1280) < 2`);
      c = await center(`${MAIN} .dlv-sp-zoom`);
      await click(c.x, c.y);
      await until(`[...document.querySelectorAll('[role=menu]')].some((m) => m.getClientRects().length > 0)`);
      assert.ok(await chooseItem("Fit"));
      await until(`!document.querySelector(${Q(".dlv-od-stage")})?.dataset.zoom`);

      // View › Filmstrip unticked hides it; ticked brings it back.
      const viewAt = await app.run(`(() => { const b = [...document.querySelectorAll(${Q(".dlv-sp-menu-t")})].find((x) => x.textContent.trim() === "View"); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      await click(viewAt.x, viewAt.y);
      await until(`[...document.querySelectorAll('[role=menu]')].some((m) => m.getClientRects().length > 0)`);
      assert.ok(await chooseItem("Filmstrip"));
      await until(`document.querySelector(${Q(".dlv-od-body")})?.dataset.film === "off" && getComputedStyle(document.querySelector(${Q(".dlv-od-film")})).display === "none"`);
      await click(viewAt.x, viewAt.y);
      await until(`[...document.querySelectorAll('[role=menu]')].some((m) => m.getClientRects().length > 0)`);
      assert.ok(await chooseItem("Filmstrip"));
      await until(`!document.querySelector(${Q(".dlv-od-body")})?.dataset.film`);

      // Every full-screen request the show makes is counted as the browser answers it (granted or refused), so a step
      // waits for full screen to have settled rather than racing a grant still on its way (Review 1 Minor 2: a grant
      // asked for by the Present button and answered after Escape could land on the next show).
      await app.run(`(() => { const rf = Element.prototype.requestFullscreen; window.__rf0 = rf; window.__fs = { asked: 0, answered: 0 }; Element.prototype.requestFullscreen = function (...a) { window.__fs.asked++; const p = rf.apply(this, a); p.then(() => window.__fs.answered++, () => window.__fs.answered++); return p; }; return true; })()`);
      const SETTLED = `window.__fs.answered === window.__fs.asked && !document.fullscreenElement`;
      const SHOW_STATE = `({ open: document.querySelector(".dlv-sp-show")?.dataset.open ?? null, full: document.fullscreenElement?.className ?? null, fs: window.__fs, active: document.activeElement?.className ?? null })`;
      // Present from beginning (Ctrl+Shift+Enter; the slide in view is the third, where the duplicate above left it):
      // the counter steps, End, then out; Ctrl+Enter presents from the slide in view; Escape ends it.
      await app.run(`(document.querySelector(${Q(".dlv-office-deck")}).focus(), true)`);
      await key("Enter", "Enter", 13, CTRL | SHIFT);
      await until(`document.querySelector(".dlv-sp-show")?.dataset.open === "true" && !!document.querySelector(".dlv-sp-show img")`);
      assert.equal(await app.run(`document.querySelector(".dlv-sp-show-n").textContent.trim()`), "1 / 6");
      // Minor 1: a key the show does not use (T) never reaches the editor behind it.
      await key("t", "KeyT", 84);
      await key("ArrowRight", "ArrowRight", 39);
      await until(`document.querySelector(".dlv-sp-show-n")?.textContent.trim() === "2 / 6"`);
      await key(" ", "Space", 32);
      await until(`document.querySelector(".dlv-sp-show-n")?.textContent.trim() === "3 / 6"`);
      await key("End", "End", 35);
      await until(`document.querySelector(".dlv-sp-show-n")?.textContent.trim() === "6 / 6"`);
      await key("ArrowRight", "ArrowRight", 39);
      await until(`document.querySelector(".dlv-sp-show-n")?.textContent.trim() === "End"`);
      await key("ArrowRight", "ArrowRight", 39);
      await until(`document.querySelector(".dlv-sp-show")?.dataset.open !== "true"`);
      assert.equal(await app.run(`document.querySelector(${Q(".dlv-od-slide")})?.dataset.tool ?? null`), null, "T during the show switched no tool");
      // P2-2: focus is back on Present once the show and full screen let go.
      await until(`document.activeElement?.classList.contains("dlv-sp-present-btn") && !document.fullscreenElement`);
      assert.equal(await app.run(`document.querySelectorAll('[role="dialog"][aria-modal="true"]').length`), 0, "the show's dialog went with it");
      // The Present button starts it again, from the slide in view.
      c = await center(`${MAIN} .dlv-sp-present-btn`);
      await click(c.x, c.y);
      await until(`document.querySelector(".dlv-sp-show")?.dataset.open === "true"`);
      await until(`document.querySelector(".dlv-sp-show-n")?.textContent.trim() === "3 / 6"`);
      const showBox = await app.run(`(() => { const r = document.querySelector(".dlv-sp-show").getBoundingClientRect(); return { w: r.width, h: r.height }; })()`);
      assert.ok(showBox.w >= 1439 && showBox.h >= 899, "the show covers the screen");
      assert.equal(await app.run(`document.querySelectorAll('.dlv-sp-show [role="dialog"][aria-modal="true"]').length`), 1, "one modal while it is on");
      await key("Escape", "Escape", 27);
      await until(`document.querySelector(".dlv-sp-show")?.dataset.open !== "true"`);
      await until(`document.activeElement?.classList.contains("dlv-sp-present-btn")`);
      // The same where full screen is refused (the window-filling fallback), once the show before has let full screen go
      // for good: every request it made answered, nothing full screen, and the Present button where it will be pressed.
      await until(SETTLED, 15_000).catch(async (e) => {
        throw new Error(`full screen never settled after the Present button's show (${J(await app.run(SHOW_STATE))}): ${e.message}`);
      });
      await until(`document.querySelector(".dlv-sp-show")?.dataset.open !== "true" && document.activeElement?.classList.contains("dlv-sp-present-btn")`);
      await app.run(`(window.__rf = Element.prototype.requestFullscreen, Element.prototype.requestFullscreen = undefined, true)`);
      // The button pressed where it has come to rest (two reads 200ms apart agree), never mid-relayout.
      c = await center(`${MAIN} .dlv-sp-present-btn`);
      for (let i = 0; i < 15; i++) {
        await sleep(200);
        const again = await center(`${MAIN} .dlv-sp-present-btn`);
        if (again && c && again.x === c.x && again.y === c.y) break;
        c = again;
      }
      await click(c.x, c.y);
      await until(`document.querySelector(".dlv-sp-show")?.dataset.open === "true" && !document.fullscreenElement`).catch(async (e) => {
        throw new Error(`the window-filling show did not open (${J(await app.run(SHOW_STATE))}): ${e.message}`);
      });
      await key("Escape", "Escape", 27);
      await until(`document.querySelector(".dlv-sp-show")?.dataset.open !== "true" && document.activeElement?.classList.contains("dlv-sp-present-btn")`);
      await app.run(`(Element.prototype.requestFullscreen = window.__rf0, true)`);

      // #46729 Minor 3: a late full-screen grant, asked for by a show already ended, reaches a fallback show started
      // after it that never asked (`showAsked` false): it is let go at once and the fallback show stays on. The real
      // `requestFullscreen` is held back (as a slow browser grants it late) and let through only once the fallback show
      // is open, still inside the second press's transient activation, so the order is fixed, never a race with a timer.
      // Not vacuous: the grant must succeed, `fullscreenchange` must see the show full screen, and the editor's own
      // `exitFullscreen` must let it go (without the `showAsked` guard, full screen would stay and the wait below fails).
      await app.run(`(() => {
        const real = Element.prototype.requestFullscreen, realExit = Document.prototype.exitFullscreen;
        const late = (window.__fsLate = { real, realExit, held: null, settled: false, granted: false, error: null, entered: 0, left: 0, exits: 0 });
        late.onChange = () => (document.fullscreenElement?.classList.contains("dlv-sp-show") ? late.entered++ : late.left++);
        document.addEventListener("fullscreenchange", late.onChange);
        Document.prototype.exitFullscreen = function (...a) { late.exits++; return realExit.apply(this, a); };
        Element.prototype.requestFullscreen = function (...a) {
          return new Promise((ok, no) => { late.held = () => real.apply(this, a).then(() => { late.granted = true; ok(); }, (e) => { late.error = String(e); no(e); }).finally(() => (late.settled = true)); });
        };
        return true;
      })()`);
      try {
        c = await center(`${MAIN} .dlv-sp-present-btn`);
        await click(c.x, c.y);
        await until(`document.querySelector(".dlv-sp-show")?.dataset.open === "true" && typeof window.__fsLate.held === "function"`);
        // Ended before its grant came.
        await key("Escape", "Escape", 27);
        await until(`document.querySelector(".dlv-sp-show")?.dataset.open !== "true" && !document.fullscreenElement`);
        assert.equal(await app.run(`window.__fsLate.settled`), false, "the first show's grant is still held");
        // Full screen refused: the window-filling fallback, which never asks.
        await app.run(`(Element.prototype.requestFullscreen = undefined, true)`);
        c = await center(`${MAIN} .dlv-sp-present-btn`);
        await click(c.x, c.y);
        await until(`document.querySelector(".dlv-sp-show")?.dataset.open === "true" && !document.fullscreenElement`);
        // The first show's grant arrives now, while the fallback show is on.
        await app.run(`(window.__fsLate.held(), true)`);
        await until(`window.__fsLate.settled && window.__fsLate.entered >= 1 && window.__fsLate.left >= 1 && !document.fullscreenElement`);
        const late = await app.run(`(({ granted, error, entered, left, exits }) => ({ granted, error, entered, left, exits }))(window.__fsLate)`);
        assert.equal(late.granted, true, `the late grant was given (${late.error})`);
        assert.equal(late.entered, 1, "the show went full screen once, from the late grant");
        assert.ok(late.exits >= 1, "the editor let the late grant go itself");
        // Settled: no exit still to come ends the fallback show.
        await sleep(400);
        assert.deepEqual(await app.run(`({ open: document.querySelector(".dlv-sp-show")?.dataset.open ?? null, full: !!document.fullscreenElement, entered: window.__fsLate.entered })`), { open: "true", full: false, entered: 1 });
        await key("Escape", "Escape", 27);
        await until(`document.querySelector(".dlv-sp-show")?.dataset.open !== "true" && document.activeElement?.classList.contains("dlv-sp-present-btn")`);
      } finally {
        await app.run(`(() => { const l = window.__fsLate; Element.prototype.requestFullscreen = l.real; Document.prototype.exitFullscreen = l.realExit; document.removeEventListener("fullscreenchange", l.onChange); delete window.__fsLate; return true; })()`);
      }
      // Nothing leaks into what follows: the browser's own methods are back (`__rf0`, from before the `__fs` count wrapped it).
      assert.equal(await app.run(`Element.prototype.requestFullscreen === window.__rf0 && /\\[native code\\]/.test(String(Element.prototype.requestFullscreen)) && /\\[native code\\]/.test(String(Document.prototype.exitFullscreen)) && !("__fsLate" in window)`), true);

      // P1-1: the deck opened in the Deliverable Overlay closes on Escape (a hidden show never holds it).
      await app.run(`__pill.canvas.overlay({ bytes: ${J(bytes.toString("base64"))}, mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", name: "Overlay deck.pptx" })`);
      await until(`!!document.querySelector(".dlo .dlv-office-deck .dlv-od-pick img")`, 30_000);
      await sleep(400);
      await app.run(`(document.querySelector(".dlo")?.focus(), true)`);
      await key("Escape", "Escape", 27);
      await until(`!document.querySelector(".dlo")`, 10_000);

      // A phone: the menu bar folds into the strip's Menus button (Iter 1.6); the toolbar is a row that scrolls sideways
      // and the page never does.
      await app.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 0, mobile: true });
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await until(`matchMedia("(pointer: coarse)").matches && innerWidth === 390`);
      await pick(ownerKey).catch(() => undefined);
      await until(`(() => { const e = document.querySelector(${Q(".dlv-sp-menus")}); return !!e && e.getClientRects().length > 0; })()`);
      const phone = await app.run(`(() => { const q = (s) => document.querySelector(${J(MAIN)} + " " + s); const shown = (e) => !!e && e.getClientRects().length > 0; const strip = (e) => !!e && e.hasAttribute("data-scroll-x") && e.scrollHeight <= e.clientHeight + 1; return { menubar: shown(q(".dlv-sp-menubar")), menus: shown(q(".dlv-sp-menus")), toolbar: strip(q(".dlv-sp-toolbar")), overflowX: document.documentElement.scrollWidth > innerWidth + 1 }; })()`);
      assert.deepEqual(phone, { menubar: false, menus: true, toolbar: true, overflowX: false });
      // Menus by the keys: Enter opens the list of menus in the bar's order; Enter on File drills in, the keys on its way
      // back in this button's own column, File's lines under it; Enter there drills out, the keys on File in the list.
      const enter = async () => {
        for (const type of ["keyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}) });
      };
      const focused = `(() => { const a = document.activeElement; return a ? { cls: a.className, text: a.textContent.trim(), drill: a.closest("[data-drill]")?.getAttribute("data-drill") ?? null } : null; })()`;
      await app.run(`(document.querySelector(${Q(".dlv-sp-menus")}).focus(), true)`);
      await enter();
      await until(`[...document.querySelectorAll(".dlv-sp-drill")].some((m) => m.getClientRects().length > 0)`);
      const column = await app.run(`[...document.querySelectorAll(".dlv-sp-drill")].find((m) => m.getClientRects().length > 0).getAttribute("data-drill")`);
      assert.ok(column, "the open column carries its button's mark");
      assert.deepEqual(await openMenuItems(), ["File", "Edit", "View", "Insert", "Format", "Slide", "Arrange"], "Menus lists the bar's menus in its order");
      await app.run(`([...document.querySelectorAll(${J(`[data-drill="${column}"] .dlv-sp-sub`)})].find((x) => x.textContent.trim() === "File").focus(), true)`);
      await enter();
      await until(`(${focused})?.cls.includes("dlv-sp-back")`);
      const inFile = await app.run(focused);
      assert.deepEqual({ text: inFile.text, drill: inFile.drill }, { text: "File", drill: column }, `Enter on File: the keys on its way back, in this button's column (${J(inFile)})`);
      const fileLines = await openMenuItems();
      assert.ok(fileLines.some((t) => t.startsWith("Download")), `File's Download in the drilled column (${J(fileLines)})`);
      for (const w of ["Save revision", "Discard edits"]) assert.ok(!fileLines.some((t) => t.startsWith(w)), `no ${w} in the drilled column: every edit saves itself (${J(fileLines)})`);
      assert.ok(!fileLines.includes("Edit"), "inside File the list of menus is gone");
      await enter();
      await until(`(${focused})?.cls.includes("dlv-sp-sub")`);
      const outOfFile = await app.run(focused);
      assert.deepEqual({ text: outOfFile.text, drill: outOfFile.drill }, { text: "File", drill: column }, `back out: the keys on File in the list (${J(outOfFile)})`);
      await key("Escape", "Escape", 27);
      await until(`![...document.querySelectorAll('[role=menu]')].some((m) => m.getClientRects().length > 0)`);
      // Menus by a finger: a tap on Menus opens the list, a tap on File drills in (its lines under the way back). Each
      // tap waits for its target to stand still over two reads, nothing in a menu still moving: never a fixed pause.
      const tap = async (x, y) => {
        await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
        await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      };
      const settled = async (expr, what) => {
        let last = null;
        for (let i = 0; i < 40; i++) {
          const at = await app.run(expr);
          const moving = await app.run(`[...document.querySelectorAll("[role=menu]")].reduce((n, e) => n + e.getAnimations({ subtree: true }).filter((a) => a.playState === "running").length, 0)`);
          if (at && last && at.x === last.x && at.y === last.y && moving === 0) return at;
          last = at;
          await app.run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
        }
        throw new Error(`${what} never stood still (${J(last)})`);
      };
      const shownCol = `[...document.querySelectorAll(".dlv-sp-drill")].find((m) => m.getClientRects().length > 0)`;
      const menusAt = await settled(`(() => { const e = document.querySelector(${Q(".dlv-sp-menus")}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`, "the Menus button");
      await tap(menusAt.x, menusAt.y);
      await until(`!!${shownCol}`).catch((e) => { throw new Error(`a tap on Menus opened no list: ${e.message}`); });
      const tapped = await app.run(`${shownCol}.getAttribute("data-drill")`);
      assert.ok(tapped, "the tapped column carries its button's mark");
      assert.deepEqual(await openMenuItems(), ["File", "Edit", "View", "Insert", "Format", "Slide", "Arrange"], "a tap on Menus lists the bar's menus in its order");
      const fileAt = await settled(`(() => { const e = [...document.querySelectorAll(${J(`[data-drill="${tapped}"] .dlv-sp-sub`)})].find((x) => x.textContent.trim() === "File"); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`, "File in the list");
      await tap(fileAt.x, fileAt.y);
      await until(`!!document.querySelector(${J(`[data-drill="${tapped}"] .dlv-sp-back`)})`).catch(async (e) => {
        throw new Error(`a tap on File drilled nowhere (${J(await openMenuItems())}): ${e.message}`);
      });
      const tappedLines = await openMenuItems();
      assert.ok(tappedLines.some((t) => t.startsWith("Download")), `a tap on File: its Download in the drilled column (${J(tappedLines)})`);
      for (const w of ["Save revision", "Discard edits"]) assert.ok(!tappedLines.some((t) => t.startsWith(w)), `a tap on File: no ${w} in the drilled column (${J(tappedLines)})`);
      assert.ok(!tappedLines.includes("Edit"), "a tap on File: the list of menus is gone");
      await key("Escape", "Escape", 27);
      await until(`![...document.querySelectorAll('[role=menu]')].some((m) => m.getClientRects().length > 0)`);
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: false });
      await app.send("Emulation.clearDeviceMetricsOverride");

      if (SHOTS) await shots(app, { open, until, key, MAIN, Q, ownerKey, HIT, center, click, CTRL });
    } finally {
      await app.close();
    }
  });
});

/** The 4-layer gate's pictures: three devices, Dark and Light, a shape picked, a menu open (desktop) and Present. */
async function shots(app, { open, until, key, MAIN, Q, ownerKey, HIT, center, click, CTRL }) {
  mkdirSync(SHOTS, { recursive: true });
  const DEVICES = [
    { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
    { name: "tablet", width: 834, height: 1194, touch: true, mobile: false },
    { name: "phone", width: 390, height: 844, touch: true, mobile: true },
  ];
  const manifest = [];
  const snap = async (name) => {
    await sleep(350);
    const { data } = await app.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(data, "base64"));
    const facts = await app.run(`({ overflowX: document.documentElement.scrollWidth > innerWidth + 1, show: document.querySelector(".dlv-sp-show")?.dataset.open === "true", picked: !!document.querySelector(${Q(".dlv-od-sel")}) })`).catch(() => null);
    manifest.push({ name, ...facts });
  };
  for (const device of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 2, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const theme of ["dark", "light"]) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(theme)}), true)`);
      await app.send("Page.reload", { ignoreCache: false });
      await sleep(500);
      await until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
      await open();
      // A shape picked: the contextual toolbar (and, wide, the Format options panel).
      await app.run(`(document.querySelector(${J(HIT(ownerKey))}).click(), document.querySelector(${J(HIT(ownerKey))}).focus(), true)`);
      await until(`!!document.querySelector(${Q(".dlv-od-sel")})`);
      await snap(`slides-${device.name}-${theme}-selected`);
      if (device.name === "desktop") {
        const at = await app.run(`(() => { const b = [...document.querySelectorAll(${Q(".dlv-sp-menu-t")})].find((x) => x.textContent.trim() === "Format"); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
        await click(at.x, at.y);
        await until(`[...document.querySelectorAll('[role=menu]')].some((m) => m.getClientRects().length > 0)`);
        await snap(`slides-${device.name}-${theme}-format-menu`);
        await key("Escape", "Escape", 27);
        await sleep(200);
      }
      // Present, from the slide in view.
      await app.run(`(document.querySelector(${Q(".dlv-office-deck")}).focus(), true)`);
      await key("Escape", "Escape", 27);
      await key("Enter", "Enter", 13, CTRL);
      await until(`document.querySelector(".dlv-sp-show")?.dataset.open === "true" && !!document.querySelector(".dlv-sp-show img")`);
      await key("ArrowRight", "ArrowRight", 39);
      await until(`document.querySelector(".dlv-sp-show-n")?.textContent.trim() === "2 / 6" && !!document.querySelector(".dlv-sp-show img")`);
      await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 20, y: 20 });
      await snap(`slides-${device.name}-${theme}-present`);
      await key("Escape", "Escape", 27);
      await until(`document.querySelector(".dlv-sp-show")?.dataset.open !== "true"`);
    }
  }
  await app.send("Emulation.setTouchEmulationEnabled", { enabled: false });
  writeFileSync(join(SHOTS, "manifest.json"), JSON.stringify(manifest, null, 2));
}
