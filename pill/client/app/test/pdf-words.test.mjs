// Words chosen on a PDF with a mouse (`adapters/pdfWords.ts`), what needs no page: which presses are taken for a choice
// of words, the box around them, their boxes in the editor's page space, which device has textglide at all, and what a
// press or a field elsewhere does to the words. How it behaves is `pdf-words-browser.test.mjs`.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadMany } from "./ts.mjs";

const [W, M] = await loadMany(["deliverables/adapters/pdfWords", "deliverables/pdf/pdfEditModel"]);
const read = (f) => readFileSync(new URL(`../src/deliverables/${f}`, import.meta.url), "utf8");

/** A mouse's press on the page's words, while the PDF is only read: taken. */
const PRESS = { type: "mouse", button: 0, primary: true, onPage: true, onMark: false, tool: null, annotating: false, onWords: true };
const ignored = (over) => W.ignorePress({ ...PRESS, ...over });

describe("which presses choose words", () => {
  test("a mouse's main button on the page, on its words or off them; nothing else's", () => {
    assert.equal(ignored({}), false);
    assert.equal(ignored({ onWords: false }), false, "a drag may start in the margin");
    for (const over of [{ type: "touch" }, { type: "pen" }, { type: "" }, { button: 1 }, { button: 2 }, { primary: false }, { menu: true }, { onPage: false }, { onMark: true }, { onStamp: true }]) assert.equal(ignored(over), true, JSON.stringify(over));
  });

  test("while Notes annotates, a press off the words is the page's (a pin or a box)", () => {
    assert.equal(ignored({ annotating: true }), false);
    assert.equal(ignored({ annotating: true, onWords: false }), true);
    assert.equal(ignored({ annotating: true, onMark: true }), true);
  });

  test("while editing, only the tools that work on words take it, on the words or off them", () => {
    const tools = M.TOOL_GROUPS.flatMap((g) => g.tools);
    assert.ok(tools.length >= 13, tools.join(" "));
    for (const tool of tools) {
      const words = ["select", "highlight", "underline", "strike"].includes(tool);
      for (const onWords of [true, false]) assert.equal(ignored({ tool, onWords }), !words, `${tool} ${onWords}`);
      assert.equal(ignored({ tool, onMark: true }), true, `${tool} on a mark`);
      assert.equal(ignored({ tool, type: "touch" }), true, `${tool} with a finger`);
    }
    assert.deepEqual([...W.TEXT_PICK_TOOLS].sort(), ["highlight", "select", "strike", "underline"]);
  });
});

describe("their boxes", () => {
  test("the box around them all, held to the page; none for none", () => {
    assert.equal(W.union([]), null);
    const u = W.union([{ x: 0.5, y: 0.2, w: 0.25, h: 0.05 }, { x: 0.25, y: 0.3, w: 0.5, h: 0.2 }]);
    for (const [k, v] of Object.entries({ x: 0.25, y: 0.2, w: 0.5, h: 0.3 })) assert.ok(Math.abs(u[k] - v) < 1e-9, `${k}: ${u[k]}`);
    const over = W.union([{ x: -0.1, y: 0.9, w: 1.5, h: 0.5 }]);
    assert.equal(over.x, 0);
    assert.equal(over.w, 1);
    assert.ok(Math.abs(over.y + over.h - 1) < 1e-9);
  });

  test("the browser's boxes as one for each line's run, in whatever order it gives them; two columns stay two", () => {
    const page = { left: 20, top: 100, width: 600, height: 800 };
    const box = (left, top, right, bottom) => ({ left: left + 20, top: top + 100, right: right + 20, bottom: bottom + 100 });
    const boxes = (...all) => W.lineBoxes(all, page).map((r) => [r.x * 600, r.y * 800, (r.x + r.w) * 600, (r.y + r.h) * 800].map((v) => Math.round(v * 10) / 10));
    // Two lines wholly chosen: each column's span and its words, a hair apart (WebKit) or a pixel or two (Chromium).
    for (const off of [0, 0.2, 1.5, 2.5]) {
      const [l, lw, r, rw] = [box(60, 100, 220, 116), box(60, 100 + off, 220, 116), box(300, 100, 460, 116), box(300, 100 + off, 460, 116)];
      const want = [[60, 100, 220, 116], [300, 100, 460, 116]];
      for (const order of [[l, lw, r, rw], [l, r, lw, rw], [rw, l, r, lw], [lw, rw, r, l]]) assert.deepEqual(boxes(...order).sort((a, b) => a[0] - b[0]), want, `${off}`);
    }
    // The line's own pieces are one run (its words, then the space that ends it), also joined by one that comes last.
    assert.deepEqual(boxes(box(60, 100, 220, 116), box(215, 101, 230, 116)), [[60, 100, 230, 116]]);
    assert.deepEqual(boxes(box(60, 100, 120, 116), box(180, 100, 220, 116), box(119, 100, 181, 116)), [[60, 100, 220, 116]]);
    // Lines one under the other stay their own, tight leading too; an empty box is none.
    assert.equal(boxes(box(60, 100, 220, 116), box(60, 113, 220, 129)).length, 2);
    assert.deepEqual(boxes(box(60, 100, 60, 116)), []);
  });

  test("in page space: their own order kept, none merged, each held to the page, an empty one left out", () => {
    const page = { width: 600, height: 800 };
    // The left column to its foot, then the right one: `selectionRects` would sort these by height and weave them.
    const rects = [{ x: 0.1, y: 0.2, w: 0.3, h: 0.02 }, { x: 0.1, y: 0.3, w: 0.3, h: 0.02 }, { x: 0.6, y: 0.2, w: 0.3, h: 0.02 }];
    assert.deepEqual(M.pointRects(rects, page), [[60, 160, 240, 176], [60, 240, 240, 256], [360, 160, 540, 176]]);
    assert.deepEqual(M.pointRects([{ x: 0.1, y: 0.2, w: 0.2, h: 0.1 }, { x: 0.3, y: 0.2, w: 0.2, h: 0.1 }], page).length, 2, "touching boxes stay two");
    assert.deepEqual(M.pointRects([{ x: -0.1, y: 0.95, w: 1.3, h: 0.1 }], page), [[0, 760, 600, 800]]);
    assert.deepEqual(M.pointRects([{ x: 1.1, y: 0.2, w: 0.2, h: 0.1 }], page), []);
  });

  test("a text layer with other than one box for each item is left to the browser", () => {
    assert.equal(W.itemsMatch([1, 2], [1, 2]), true);
    assert.equal(W.itemsMatch([1, 2, 3], [1, 2]), false);
    assert.equal(W.itemsMatch([], []), true);
  });
});

describe("a press on the view, the turn it lets go, and one elsewhere", () => {
  /** The wrapper over a stand-in for textglide and for the page: `at` sends an event to `window` or the document. */
  const stand = async (t, host = {}) => {
    const was = ["window", "document", "Element", "getSelection"].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
    t.after(() => was.forEach(([k, d]) => (d ? Object.defineProperty(globalThis, k, d) : delete globalThis[k])));
    const put = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
    put("Element", class { closest() { return null; } matches() { return !!this.field; } contains(n) { return !n?.outside && !n?.bar; } });
    put("window", new EventTarget());
    put("document", new EventTarget());
    const range = { isCollapsed: true, rangeCount: 0, anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0, getRangeAt: () => ({ commonAncestorContainer: null }), setBaseAndExtent() {} };
    put("getSelection", () => range);
    const choose = (node) => Object.assign(range, { isCollapsed: false, rangeCount: 1, anchorNode: node, focusNode: node, focusOffset: 5 });
    let sel = null;
    let opts;
    /** textglide's commit: its words, the browser's selection set to them, then what it says. */
    const commit = (text, complete) => {
      sel = text && { anchor: 1, focus: 2, isDragging: false, incompletePages: [], pages: [{ page: 1, text, rects: [{ x: 0, y: 0, width: 0.5, height: 0.1 }] }] };
      if (sel) choose({ own: true });
      opts.onChange(sel);
      if (complete) opts.onComplete(sel);
    };
    const ctl = { getSelection: () => sel, clear: () => commit(null, true), registerPage() {}, unregisterPage() {}, reset() {}, destroy() {}, getPageLayout: () => null, setSelection: () => commit(sel.pages[0].text, true), selectAll: () => commit("all", true) };
    const words = W.createPdfWords({ tool: () => null, annotating: () => false, onWords: () => true, ...host }, async () => ({ createPdfSelection: (o) => ((opts = o), ctl) }));
    const done = [];
    words.onDone((p) => done.push(p.text));
    const view = new Element();
    // The file's surface round the view: its own bars and Notes (`bar`) are in it, the rest of the app is not.
    view.closest = (s) => (s === ".dlv" ? Object.assign(new Element(), { contains: (n) => !n.outside }) : null);
    const close = words.open(view, view);
    t.after(close);
    words.show({ page: 1, textDivs: [] });
    await new Promise((r) => setTimeout(r, 0));
    const at = (to, type, over = {}, target = view) => to.dispatchEvent(Object.defineProperty(Object.assign(new Event(type), { isPrimary: true, pointerType: "mouse", button: 0, ...over }), "target", { value: target }));
    const drag = (text) => (at(window, "pointerdown"), at(window, "pointerup"), commit(text, true));
    /** Something of the app's outside the file's surface. */
    const elsewhere = (over = {}) => Object.assign(new Element(), { outside: true, ...over });
    /** The browser lets its selection go. */
    const collapse = () => (Object.assign(range, { isCollapsed: true }), at(document, "selectionchange"));
    return { words, done, choose, at, drag, commit, elsewhere, collapse, asks: () => opts.shouldIgnoreTarget(view) };
  };

  test("a page drawn again before that turn ends says no second quote; the next drag says its own", async (t) => {
    const { words, done, drag } = await stand(t);
    drag("one");
    assert.equal(words.gliding(), true, "the release's own mouseup still finds the press textglide's");
    getSelection().isCollapsed = true;
    words.show({ page: 1, textDivs: [] });
    words.selectAll();
    assert.deepEqual(done, ["one"]);
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(words.gliding(), false);
    drag("two");
    assert.deepEqual(done, ["one", "two"]);
  });

  test("other words the browser chose before that turn ends take over; its own echo, and a drag still held, do not", async (t) => {
    const { words, choose, at, drag, commit } = await stand(t);
    drag("one");
    at(document, "selectionchange");
    assert.equal(words.read()?.text, "one", "the browser's selection, as textglide set it");
    choose({ other: true });
    at(document, "selectionchange");
    assert.equal(words.gliding(), true, "still the turn it let go in");
    assert.equal(words.read(), null);
    at(window, "pointerdown");
    commit("three", false);
    choose({ other: true });
    at(document, "selectionchange");
    assert.equal(words.read()?.text, "three");
  });

  const settled = () => new Promise((r) => setTimeout(r, 5));

  test("a finger's or a pen's mousedown, sent once its press has ended, is never textglide's; a mouse's own press is", async (t) => {
    const { at, asks } = await stand(t);
    assert.equal(asks(), true, "no press yet");
    for (const pointerType of ["touch", "pen"]) {
      at(window, "pointerdown", { pointerType });
      assert.equal(asks(), true, pointerType);
      at(window, "pointerup", { pointerType });
      await settled();
      assert.equal(asks(), true, `${pointerType}, let go`);
    }
    at(window, "pointerdown");
    assert.equal(asks(), false, "a mouse's, held");
    at(window, "pointerup");
    await settled();
    assert.equal(asks(), true, "a mouse's, let go");
  });

  test("a press outside the surface lets the words go once the browser lets its own go", async (t) => {
    const { words, at, drag, elsewhere, collapse } = await stand(t);
    drag("one");
    await settled();
    at(window, "pointerdown", {}, elsewhere());
    assert.equal(words.read()?.text, "one", "a button that keeps the browser's selection keeps these");
    collapse();
    assert.equal(words.read(), null);
  });

  test("the surface's own bars, a right-click, a page drawn again and Notes open keep them", async (t) => {
    let annotating = false;
    const { words, at, drag, elsewhere, collapse } = await stand(t, { annotating: () => annotating });
    const kept = (why) => {
      collapse();
      assert.equal(words.read()?.text, "one", why);
    };
    drag("one");
    await settled();
    at(window, "pointerdown", {}, elsewhere({ outside: false, bar: true }));
    kept("a press on the surface's own bar, or in its Notes");
    drag("one");
    await settled();
    at(window, "pointerdown", { button: 2 }, elsewhere());
    kept("a right-click elsewhere");
    drag("one");
    await settled();
    at(window, "pointerdown", {}, elsewhere());
    words.hide();
    kept("the text layer's own collapse, the page drawn again");
    words.show({ page: 1, textDivs: [] });
    drag("one");
    await settled();
    annotating = true;
    at(window, "pointerdown", {}, elsewhere());
    kept("Notes open: the words are the note's place");
    at(document, "focusin", {}, elsewhere({ field: true }));
    assert.equal(words.read()?.text, "one", "and stay while it is written");
    annotating = false;
    at(document, "focusin", {}, elsewhere({ field: true }));
    assert.equal(words.read(), null, "Notes closed: a field takes Copy, so they go");
  });
});

describe("which devices have it", () => {
  const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15";
  /** Every answer `watchGlide` gives on a device with a mouse or a trackpad. */
  const answers = (t, userAgent, maxTouchPoints) => {
    const was = ["navigator", "matchMedia"].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
    t.after(() => was.forEach(([k, d]) => (d ? Object.defineProperty(globalThis, k, d) : delete globalThis[k])));
    Object.defineProperty(globalThis, "navigator", { value: { userAgent, maxTouchPoints }, configurable: true });
    Object.defineProperty(globalThis, "matchMedia", { value: () => Object.assign(new EventTarget(), { matches: true }), configurable: true });
    const said = [];
    W.watchGlide((ok) => said.push(ok))();
    return said;
  };

  test("a Mac and a touch laptop do; an iPad with a trackpad, by either of its names, and Firefox do not", (t) => {
    assert.deepEqual(answers(t, MAC, 0), [true]);
    assert.deepEqual(answers(t, "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36", 10), [true]);
    assert.deepEqual(answers(t, MAC, 5), [], "an iPad calls itself a Mac");
    assert.deepEqual(answers(t, "Mozilla/5.0 (iPad; CPU OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1", 5), []);
    assert.deepEqual(answers(t, "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:145.0) Gecko/20100101 Firefox/145.0", 0), []);
  });
});

describe("where it stands", () => {
  test("textglide is loaded only when a view asks: a type import and one lazy import, and nothing outside the adapters", () => {
    const src = read("adapters/pdfWords.ts").replace(/^\s*(\/\/|\*|\/\*).*$/gm, "");
    assert.deepEqual([...src.matchAll(/^import (type )?.*from "([^"]+)";$/gm)].map((m) => [!!m[1], m[2]]), [[true, "textglide"], [false, "./selectors"], [true, "./types"]]);
    assert.equal([...src.matchAll(/=> import\("textglide"\)/g)].length, 1);
  });

  test("its blue is the browser's on the page too, and the browser's is not drawn under it", () => {
    const css = read("adapters/adapters.css");
    assert.match(css, /\n\.dla-pdf-page\{--textglide-color:rgb\(17 85 204\);--textglide-opacity:\.22\}/);
    assert.match(css, /\n\.dla-pdf-page \.textLayer ::selection\{background:rgb\(17 85 204 \/ \.22\);color:transparent\}/);
    assert.match(css, /\[data-textglide-owning="true"\] \.dla-pdf-page \.textLayer ::selection\{background:transparent\}/);
    assert.match(css, /\n\.dla-glide\{[^}]*z-index:1;pointer-events:none;mix-blend-mode:multiply\}/);
    // The words a note is on, once nothing chooses them: the same blue, and never drawn twice.
    assert.match(css, /\n\.dla-words\{[^}]*background:rgb\(17 85 204 \/ \.22\)\}\n\.dla-pdf-page\[data-textglide-active\] \.dla-words\{display:none\}/);
    const adapter = read("adapters/PdfAdapter.tsx");
    assert.ok(adapter.indexOf('import "textglide/styles.css";') < adapter.indexOf('import "../pdf/pdf-editor.css";'));
  });

  test("the words bar stands 12px off a mouse's words and 8px off a finger's, above them or below; a mark's actions keep 8px", () => {
    const css = read("pdf/pdf-editor.css");
    assert.match(css, /\n\.pdfe-sel-actions,\.pdfe-pop\{[^}]*transform:translate\(-50%,calc\(-100% - var\(--pdfe-gap,8px\)\)\)/);
    assert.match(css, /\n:is\(\.pdfe-sel-actions,\.pdfe-pop\)\[data-below\]\{transform:translate\(-50%,var\(--pdfe-gap,8px\)\)\}/);
    assert.deepEqual([...css.matchAll(/([^{}\n]*)\{--pdfe-gap:([^}]*)\}/g)].map((m) => [m[1], m[2]]), [[".pdfe-markup", "12px"]]);
    assert.match(css, /@media \(any-pointer:fine\)\{\.pdfe-markup\{--pdfe-gap:12px\}\}/);
    assert.match(read("pdf/PdfPageOverlay.tsx"), /b\(\)\[1\] \* c\.scale\(\) < pickPopH\(\) \+ 20;/);
  });
});
