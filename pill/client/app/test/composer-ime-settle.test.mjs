// TEAR-W13 (`composer-ime-selection.tear.tsx`): a loading chip's answer (an upload kept, or nothing made of a pasted
// picture) redraws the composer's words, and a redraw while an input method composes a word wipes the composition from
// under the member. `afterComposing` holds the answer until the composition ends; the real-DOM model drives Chromium's
// IME, this pins the rule without a page.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const { afterComposing } = await load("thread/composerModel");

/** An editor that composes when told, and says so to its listeners as `@ui-sdk/core` does. */
function editor(composing) {
  const listeners = new Set();
  return {
    composing: () => composing,
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    set(next) {
      composing = next;
      for (const l of [...listeners]) l({ type: next ? "compositionstart" : "compositionend" });
    },
    listeners,
  };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

test("an answer with no composition under way settles at once", async () => {
  const ed = editor(false);
  assert.equal(await afterComposing(Promise.resolve("kept"), () => ed), "kept");
  await assert.rejects(afterComposing(Promise.reject(new Error("none")), () => ed), /none/);
});

test("an answer that comes while a word is composed waits for the composition to end", async () => {
  const ed = editor(true);
  let settled = null;
  afterComposing(Promise.resolve("kept"), () => ed).then((v) => (settled = v));
  let failed = null;
  afterComposing(Promise.reject(new Error("nothing made")), () => ed).catch((e) => (failed = e.message));
  await tick();
  assert.equal(settled, null, "a resolved answer waited");
  assert.equal(failed, null, "a rejected answer waited");
  ed.set(false);
  await tick();
  assert.equal(settled, "kept");
  assert.equal(failed, "nothing made");
  assert.equal(ed.listeners.size, 0, "its listeners let go");
});

test("a field gone (no editor) never holds the answer", async () => {
  assert.equal(await afterComposing(Promise.resolve(1), () => undefined), 1);
});

// The rest of W13's RichEditor fixes are pinned in real Chromium (tear.browser-pins.json), which CI does not run: their
// wiring is held here, so a rebase or edit that drops one fails the browser-free suite too.
const { readFileSync } = await import("node:fs");
const editorSrc = readFileSync(new URL("../src/thread/RichEditor.tsx", import.meta.url), "utf8");

test("RichEditor: both loading chips settle through settles() (IME wait, caret kept past an empty chip)", () => {
  assert.equal(editorSrc.match(/resolve: settles\(h\.id, h\.chipWork\(\)\)/g)?.length, 2, "the upload's chip and the pasted picture's chip");
  assert.doesNotMatch(editorSrc, /resolve: (?!settles\()/, "no chip settles without settles()");
  assert.match(editorSrc, /const answer = afterComposing\(work, composer\);/);
});

test("RichEditor: a cancelled composition's placeholder <br> is taken out, listeners put on and taken off together", () => {
  for (const type of ["compositionend", "input"]) {
    assert.match(editorSrc, new RegExp(`d\\.addEventListener\\("${type}", dropPlaceholder, true\\);`), `${type} put on`);
    assert.match(editorSrc, new RegExp(`d\\.removeEventListener\\("${type}", dropPlaceholder, true\\);`), `${type} taken off`);
  }
  assert.match(editorSrc, /if \(n instanceof HTMLBRElement && !n\.hasAttribute\("data-ui-sentinel"\)\) n\.remove\(\);/);
});
