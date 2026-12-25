// #21955 Step 4 P2-1: an input method's Escape (cancelling a word it is composing) is the word's. The paragraph box
// (`DocumentEditor.tsx`) leaves that key to the input method, so it reaches the document; every frame that closes on a
// document-level Escape (the lineage, a file beside the thread, Search over the thread, a pinned file Expanded over an ask
// or a notice, a session's screenshots and their enlarged frame) returns on `composing(e)` before it prevents or closes
// anything. Safari reports the key as `keyCode 229`, others as `isComposing`.
// Each frame's own handler is read from its source and run against stand-ins for what it reads: no page is loaded.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const R = await load("shell/inlineRename", { "../sync": "const send = () => ({ answer: Promise.resolve({ ok: true }) });" });
// The split-pane check the thread's frames make (Wave N12 P2-7): the real one, so each handler runs as it is. With no
// split pane around the frame (as here) every Escape is the frame's own.
const P = await load("thread/paneScope");

/** The source with comments taken out, so a comment never satisfies a check. */
const code = (rel) =>
  readFileSync(resolve(SRC, rel), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

/** The `const onKey = (e: KeyboardEvent) => { … }` at or after `anchor`, by brace matching, as JavaScript. */
function onKeyAfter(src, anchor) {
  const at = src.indexOf(anchor);
  assert.ok(at >= 0, `anchor ${JSON.stringify(anchor)} is in the source`);
  const open = src.indexOf("const onKey = (e: KeyboardEvent) => {", at);
  assert.ok(open >= 0, `an Escape handler follows ${JSON.stringify(anchor)}`);
  let depth = 0;
  let i = src.indexOf("{", src.indexOf("=>", open));
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) break;
  }
  // Its annotations taken out (the handler's own, and a one-parameter arrow's inside it, as PinFrame's
  // `(el: Element) =>`): what is left is plain JavaScript (no casts in these handlers).
  const js = src
    .slice(open, i + 1)
    .replace(/^const onKey = \(e: KeyboardEvent\) =>/, "(e) =>")
    .replace(/\((\w+): [A-Z][A-Za-z]*\) =>/g, "($1) =>");
  assert.doesNotMatch(js, /\bas [A-Z]|: [A-Z][A-Za-z]+[,)]/, "no TypeScript left in the handler");
  return js;
}

class Element {
  closest() {
    return null;
  }
  contains() {
    return false;
  }
}

/**
 * The frame's handler, bound to stand-ins: the frame is over (its mode `over`, or `opts.mode`), no menu or modal dialog
 * is open (both `querySelector` and `querySelectorAll` find nothing), the frame's own `box` is mounted, and whatever
 * closes it is counted. SessionScreenshotStrip's enlarged frame is open with `opts.big`; closing it is counted apart.
 */
function handler(js, opts = {}) {
  const closed = { n: 0 };
  const closedBig = { n: 0 };
  const shut = () => void closed.n++;
  const props = { layout: { mode: () => "over", dismiss: shut }, onClose: shut, onEscape: shut };
  const document = { querySelector: () => null, querySelectorAll: () => [] };
  const box = new Element();
  const onKey = new Function("composing", "props", "m", "close", "document", "Element", "KEEP_LIVE", "box", "paneOwnsKey", "big", "closeBig", "mode", "escapeTaken", `return ${js}`)(
    R.composing,
    props,
    () => "over",
    shut,
    document,
    Element,
    "[data-toast-host], [data-announcer]",
    box,
    P.paneOwnsKey,
    () => Boolean(opts.big),
    () => void closedBig.n++,
    () => opts.mode ?? "over",
    // Nothing is open over a pinned file, and no toast has the focus (`PinFrame.tsx`).
    () => false,
  );
  return { onKey, closed, closedBig };
}

const key = (over) => {
  const e = { key: "Escape", isComposing: false, keyCode: 27, defaultPrevented: false, target: new Element(), ...over };
  e.preventDefault = () => void (e.defaultPrevented = true);
  return e;
};

const FRAMES = [
  { name: "the lineage (LineageFrame)", file: "thread/ThreadLayout.tsx", anchor: "export function LineageFrame(" },
  { name: "a file beside the thread (FileFrame: phone, under 900px, iPad portrait)", file: "thread/ThreadLayout.tsx", anchor: "export function FileFrame(" },
  { name: "Search over the thread (SearchFrame)", file: "thread/ThreadLayout.tsx", anchor: "export function SearchFrame(" },
  { name: "a pinned file Expanded over an ask or a notice (PinFrame, every width)", file: "asks/PinFrame.tsx", anchor: "export function PinFrame(" },
  { name: "session screenshots over the thread (SessionScreenshotStrip)", file: "thread/SessionScreenshotStrip.tsx", anchor: "export function SessionScreenshotStrip(" },
];

describe("#21955 P2-1: a document-level Escape closer leaves an input method's Escape to it", () => {
  test("composing: isComposing or keyCode 229 on an Escape; a plain Escape is not", () => {
    assert.equal(R.composing({ key: "Escape", isComposing: true }), true);
    assert.equal(R.composing({ key: "Escape", keyCode: 229 }), true);
    assert.equal(R.composing({ key: "Escape", isComposing: false, keyCode: 27 }), false);
  });

  for (const f of FRAMES) {
    test(`${f.name}: a plain Escape closes it; a composing Escape neither closes nor is prevented`, () => {
      const src = code(f.file);
      assert.match(src, /import \{ composing \} from "\.\.\/shell\/inlineRename";/, `${f.file} uses the shared input-method check`);
      const js = onKeyAfter(src, f.anchor);

      for (const over of [{ isComposing: true }, { keyCode: 229 }, { isComposing: true, keyCode: 229 }]) {
        const { onKey, closed } = handler(js);
        const e = key(over);
        onKey(e);
        assert.equal(closed.n, 0, `${JSON.stringify(over)} closes nothing`);
        assert.equal(e.defaultPrevented, false, `${JSON.stringify(over)} is left to the input method`);
      }

      const { onKey, closed } = handler(js);
      const e = key({});
      onKey(e);
      assert.equal(closed.n, 1, "a plain Escape closes it");
      assert.equal(e.defaultPrevented, true);
    });
  }

  test("session screenshots with a frame enlarged: a composing Escape closes neither; a plain one closes the frame alone", () => {
    const js = onKeyAfter(code("thread/SessionScreenshotStrip.tsx"), "export function SessionScreenshotStrip(");
    for (const mode of ["over", "beside"]) {
      for (const over of [{ isComposing: true }, { keyCode: 229 }, { isComposing: true, keyCode: 229 }]) {
        const { onKey, closed, closedBig } = handler(js, { big: true, mode });
        const e = key(over);
        onKey(e);
        assert.equal(closedBig.n, 0, `${mode} ${JSON.stringify(over)} leaves the enlarged frame`);
        assert.equal(closed.n, 0, `${mode} ${JSON.stringify(over)} leaves the strip`);
        assert.equal(e.defaultPrevented, false, `${mode} ${JSON.stringify(over)} is left to the input method`);
      }
      const { onKey, closed, closedBig } = handler(js, { big: true, mode });
      const e = key({});
      onKey(e);
      assert.equal(closedBig.n, 1, `${mode}: a plain Escape closes the enlarged frame`);
      assert.equal(closed.n, 0, `${mode}: the strip stays`);
      assert.equal(e.defaultPrevented, true);
    }
  });
});
