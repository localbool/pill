// A card's crop cut at its foot (DL-2C polish, waves/active #21329), with no page: which kinds of file fade (never a
// picture, a player, a model or a frame, so an audio or video card's play mark stays whole, `#22912` P2-1), what counts
// as cut (inlineClip.ts `cutAtFoot`, run on boxes as layout gives them), and the wiring read from the source: the
// surface watches only a card's crop, and the one mask on a card's canvas is the cut one's. The page's own run is
// deliverables-inline-cut-browser.test.mjs.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const read = (f) => readFileSync(resolve(here, "../src", f), "utf8");
const C = await load("deliverables/inlineClip");

describe("which crops fade, and what is cut (no page)", () => {
  test("a picture, a player, a model and a frame never fade; words, grids, pages and office files do", () => {
    for (const k of ["image", "audio", "video", "model3d", "html"]) assert.equal(C.fadesWhenCut(k), false, k);
    for (const k of ["markdown", "code", "diff", "data", "pdf", "office"]) assert.equal(C.fadesWhenCut(k), true, k);
  });

  // Boxes as layout gives them: their scroll and client heights, where their box stands (`y` its top, `bottom` its
  // foot), their overflow, display and bottom padding, and what is in them (boxes, and lines of text).
  class Box {
    constructor({ ch = 100, sh = ch, top = 0, bottom = ch, y, overflow = "visible", display = "block", flex = "row", padB = 0, kids = [] } = {}) {
      Object.assign(this, { scrollHeight: sh, clientHeight: ch, clientTop: 0, scrollTop: top, foot: bottom, y: y ?? bottom - ch, nodeType: 1 });
      Object.assign(this, { overflowY: overflow, display, flexDirection: flex, paddingBottom: `${padB}px`, childNodes: kids });
      this.children = kids.filter((k) => k instanceof Box);
    }
    getBoundingClientRect() {
      return { top: this.y, bottom: this.foot };
    }
  }
  /** A line of words straight in a box (a text node). */
  const text = (t = "words that wrap") => ({ nodeType: 3, textContent: t });
  const withLayout = (f) => {
    const was = { H: globalThis.HTMLElement, cs: globalThis.getComputedStyle };
    globalThis.HTMLElement = Box;
    globalThis.getComputedStyle = (el) => ({
      overflowY: el.overflowY,
      display: el.display,
      position: "static",
      flexDirection: el.flexDirection,
      paddingBottom: el.paddingBottom,
    });
    try {
      return f();
    } finally {
      globalThis.HTMLElement = was.H;
      globalThis.getComputedStyle = was.cs;
    }
  };
  /**
   * A card's crop of a Markdown note as the reader lays it out (canvas > .dla-md > .dla-md-body > .dla-md-part > the
   * words' root > its paragraphs): the body's 20px padding under its last paragraph, whose foot is `last` (px from the
   * crop's top). `reader: "auto"` scrolls in the reader; "visible" grows the reader and the canvas clips it.
   */
  const note = ({ crop = 132, last, paras, reader = "auto" }) => {
    const ps = paras ?? [new Box({ y: 20, bottom: 50, ch: 30, kids: [text()] }), new Box({ y: 62, bottom: last, ch: last - 62, kids: [text()] })];
    const words = new Box({ y: 20, bottom: last, ch: last - 20, kids: ps });
    const part = new Box({ y: 20, bottom: last, ch: last - 20, kids: [words] });
    const body = new Box({ y: 0, bottom: last + 20, ch: last + 20, padB: 20, kids: [part] });
    const tall = last + 20;
    const md =
      reader === "auto"
        ? new Box({ y: 0, bottom: crop, ch: crop, sh: Math.max(tall, crop), overflow: "auto", kids: [body] })
        : new Box({ y: 0, bottom: tall, ch: tall, sh: tall, kids: [body] });
    return new Box({ y: 0, bottom: crop, ch: crop, sh: reader === "auto" ? crop : Math.max(tall, crop), overflow: "hidden", kids: [md] });
  };

  test("cut: the canvas runs on, or a box on its foot clips or scrolls words that run on below", () =>
    withLayout(() => {
      // The canvas itself runs on (a card with no set height, its words past 440px).
      assert.equal(C.cutAtFoot(new Box({ sh: 600, ch: 440 })), true);
      // A Markdown reader's own scroller fills the crop and runs on, two boxes down.
      const reader = new Box({ sh: 400, ch: 132, bottom: 132, overflow: "auto" });
      assert.equal(C.cutAtFoot(new Box({ ch: 132, kids: [new Box({ ch: 132, kids: [reader] })] })), true);
      // Scrolled to its end: nothing below is cut.
      const atEnd = new Box({ sh: 400, ch: 132, top: 268, bottom: 132, overflow: "auto" });
      assert.equal(C.cutAtFoot(new Box({ ch: 132, kids: [atEnd] })), false);
      // Words that fit.
      assert.equal(C.cutAtFoot(new Box({ ch: 132, kids: [new Box({ sh: 64, ch: 132, overflow: "auto" })] })), false);
    }));

  test("never cut: a box that spills visibly, one off the canvas's foot, a hidden one, or a canvas with no height", () =>
    withLayout(() => {
      // A box that spills without clipping: its parent (here the canvas, which fits) decides.
      assert.equal(C.cutAtFoot(new Box({ ch: 132, kids: [new Box({ sh: 200, ch: 40, bottom: 132 })] })), false);
      // A 1px visually hidden label that clips its words, high in the crop: not what the foot cuts.
      assert.equal(C.cutAtFoot(new Box({ ch: 132, kids: [new Box({ sh: 20, ch: 1, bottom: 30, overflow: "hidden" })] })), false);
      // A box not drawn.
      assert.equal(C.cutAtFoot(new Box({ ch: 132, kids: [new Box({ sh: 400, ch: 0, bottom: 132, overflow: "auto" })] })), false);
      assert.equal(C.cutAtFoot(new Box({ sh: 400, ch: 0 })), false);
    }));

  test("trailing padding and margins are not words: a note is cut only where a line of it runs past the crop (#33754 P2-1)", () =>
    withLayout(() => {
      for (const reader of ["auto", "visible"]) {
        // (a) Four lines whose last ends at 120px of a 132px crop: only the body's 20px padding overflows.
        const fits = note({ last: 120, reader });
        assert.equal(fits.children[0].scrollHeight - fits.children[0].clientHeight > 1 || fits.scrollHeight - fits.clientHeight > 1, true, `${reader}: overflows by padding`);
        assert.equal(C.cutAtFoot(fits), false, `${reader}: a four-line note that fits is not cut`);
        // (b) Five lines: the last ends at 150px, past the crop.
        assert.equal(C.cutAtFoot(note({ last: 150, reader })), true, `${reader}: a five-line note is cut`);
        // The same on a desktop's 152px crop: 140px fits, 170px does not.
        assert.equal(C.cutAtFoot(note({ crop: 152, last: 140, reader })), false, `${reader}: desktop fits`);
        assert.equal(C.cutAtFoot(note({ crop: 152, last: 170, reader })), true, `${reader}: desktop cut`);
      }
      // (c) A paragraph whose first line holds a `<code>` (ending at 80px) and whose words wrap on to 150px: never read
      // by its inline box, so it is cut.
      const code = new Box({ y: 62, bottom: 80, ch: 18, display: "inline", kids: [text("foo")] });
      const para = new Box({ y: 62, bottom: 150, ch: 88, kids: [text("See "), code, text(" and then the words wrap on and on past the crop")] });
      assert.equal(C.cutAtFoot(note({ last: 150, paras: [new Box({ y: 20, bottom: 50, ch: 30, kids: [text()] }), para] })), true);
      // An inline box last in a paragraph that fits is no more cut.
      const tail = new Box({ y: 100, bottom: 118, ch: 18, display: "inline", kids: [text("bar")] });
      assert.equal(C.cutAtFoot(note({ last: 118, paras: [new Box({ y: 62, bottom: 118, ch: 56, kids: [text("See "), tail] })] })), false);
      // (d) A `<pre>` (12px padding) in the crop: overflowing only by its padding is not cut; by its text, it is.
      const pre = (sh) => new Box({ y: 0, bottom: 132, ch: 132, sh, padB: 12, overflow: "auto", kids: [text("line\nline")] });
      assert.equal(C.cutAtFoot(new Box({ ch: 132, kids: [pre(140)] })), false, "a <pre> over by its padding");
      assert.equal(C.cutAtFoot(new Box({ ch: 132, kids: [pre(160)] })), true, "a <pre> over by its text");
      // A diff file's 8px bottom margin past the crop (a block's margin is outside its box): not cut.
      const file = new Box({ y: 8, bottom: 124, ch: 116, kids: [text()] });
      assert.equal(C.cutAtFoot(new Box({ ch: 132, kids: [new Box({ y: 0, bottom: 132, ch: 132, sh: 140, overflow: "auto", kids: [file] })] })), false);
      // Side by side (a flex row): the lowest cell decides, not the last.
      const row = new Box({ y: 0, bottom: 150, ch: 150, display: "flex", kids: [new Box({ y: 0, bottom: 150, ch: 150, kids: [text()] }), new Box({ y: 0, bottom: 40, ch: 40, kids: [text()] })] });
      assert.equal(C.cutAtFoot(new Box({ ch: 132, sh: 150, overflow: "hidden", kids: [row] })), true, "a flex row's tall first cell");
    }));

  test("the surface watches only a card's crop of a kind that fades, and the rule masks only a cut canvas", () => {
    const tsx = read("deliverables/DeliverableSurface.tsx");
    assert.match(tsx, /props\.placement === "inline" && fadesWhenCut\(adapter\(\)\.kind\) \? canvasEl\(\) : null/);
    assert.match(tsx, /data-cut=\{cutAtFoot\(\) \? "" : undefined\}/);
    const css = read("deliverables/deliverables.css");
    assert.match(css, /\.dlv\[data-placement=inline\] \.dlv-canvas\[data-cut\]\{-webkit-mask-image:linear-gradient\(to bottom,#000 calc\(100% - 24px\),transparent\);mask-image:/);
    // No mask on an inline canvas that is not cut (the rule #22912 P2-1 sent back), anywhere in the surface's sheets.
    for (const f of ["deliverables/deliverables.css", "deliverables/adapters/adapters.css", "thread/thread-lineage.css"]) {
      for (const rule of read(f).replace(/\/\*[\s\S]*?\*\//g, "").match(/[^{}]+\{[^}]*mask-image[^}]*\}/g) ?? []) {
        if (/inline|dlc-crop|dla-media/.test(rule.split("{")[0])) assert.match(rule.split("{")[0], /\[data-cut\]/, `${f}: ${rule.slice(0, 160)}`);
      }
    }
  });
});

