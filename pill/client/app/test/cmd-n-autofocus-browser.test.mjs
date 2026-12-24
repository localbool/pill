// ⌘N (Ctrl+N off Apple devices) from a thread's composer, in a real page: the key press App.tsx listens for, `go()`
// to New thread, `flush()`, then the new discussion's composer taking the focus (thread/Composer.tsx, its microtask
// `autoFocus(0)` and `markAutoFocused`). The pure parts and the order as written are newShortcut.test.mjs's and
// composer-autofocus.test.mjs's; this runs them together, so a New screen drawn later than the press, or one that
// stops being drawn afresh, cannot drop the focus or its mark unseen.
//
// - A mouse's or a trackpad's screen (pointer: fine): the focus lands in the new discussion's words, the composer
//   marks it as given on its own (`data-autofocused`), and What's New by itself is not held as if the member typed.
// - A touch screen with a keyboard (an iPad: touch, pointer: coarse): the same press puts the focus there at once,
//   unmarked, and What's New by itself waits for it as for anyone's typing.
// - A letter typed after it: the words are the member's, and the mark goes.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const step = (what) => console.log(`step: ${what}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A thread's own composer's words (not the new discussion's), and the new discussion's (shell/newShortcut.ts). */
const THREAD_WORDS = `document.querySelector('.th:not(.fresh) .cmp [contenteditable="true"], .th:not(.fresh) .cmp textarea')`;
const FRESH_BOX = `document.querySelector('.th.fresh .cmp form.comp')`;
/** Where the focus is and what holds it, said in one go for an assertion's message. */
const STATE = `(() => {
  const a = document.activeElement;
  const box = ${FRESH_BOX};
  return {
    hash: location.hash,
    active: a ? a.tagName + '.' + String(a.className).slice(0, 40) : null,
    inFresh: !!a?.closest('.th.fresh .cmp'),
    fresh: !!document.querySelector('.th.fresh'),
    marked: !!box?.hasAttribute('data-autofocused'),
    fine: matchMedia('(pointer: fine)').matches,
    coarse: matchMedia('(pointer: coarse)').matches,
  };
})()`;

// What's New's feed as the hub gives it (update.test.mjs's): 1.1.0 seen silently first, then 1.6.0 shown by itself.
const wnRelease = (version, over = {}) => ({ version, released_at: "2026-12-09", title: `Release ${version}`, summary: `What ${version} brings.`, highlights: [], sections: [], ...over });
const WN_RELEASES = [wnRelease("1.6.0", { title: "Calmer threads", highlights: [{ id: "fast-switch", title: "Faster switching", description: "Threads open at once." }] }), wnRelease("1.1.0")];
const feedAt = (current) => ({ schema: 1, channel: "stable", current_version: current, releases: WN_RELEASES.filter((r) => r.version <= current) });
const WN_SHEET = ".u-sheet.wnx-sheet";

/** A key press as the browser sends one (a press and its release), with `modifiers` (CDP: 2 Ctrl, 4 Meta) held. */
async function press(app, key, code, vk, modifiers = 0, text = "") {
  await app.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key, code, modifiers, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, ...(text ? { text, unmodifiedText: text } : {}) });
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, modifiers, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
}

/**
 * Opens a seeded thread, its composer focused (as the member typing there), What's New's earlier release seen, and a
 * listener on the window after the app's own that says where the focus is once the ⌘N press has been handled (the
 * app's listener and the microtasks it left run first). Presses ⌘N on an Apple device, Ctrl+N elsewhere.
 */
async function cmdNFromThread(app) {
  const project = app.world.projects[0];
  const thread = app.world.threads[0];
  step("What's New's earlier release seen, silently");
  assert.equal(await app.run(`__pill.whatsNew.auto(${J(feedAt("1.1.0"))}, { updatedFrom: null })`), "seed_silent");
  await app.until(`__pill.whatsNew.seen().local === "1.1.0"`, 10_000);

  step("a thread, its composer focused");
  await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(thread)} } })`);
  await app.until(`!!${THREAD_WORDS}`, 20_000);
  await app.run(`(${THREAD_WORDS}.focus(), true)`);
  await app.until(`!!document.activeElement?.closest('.th:not(.fresh) .cmp')`, 5_000);

  // Added after the app's own (App.tsx, installed as it settled): runs once the app has handled the press.
  await app.run(`(() => {
    window.__afterNew = null;
    window.addEventListener('keydown', (e) => {
      if (window.__afterNew || (e.key !== 'n' && e.key !== 'N')) return;
      const a = document.activeElement;
      window.__afterNew = { prevented: e.defaultPrevented, fresh: !!document.querySelector('.th.fresh'), inFresh: !!a?.closest('.th.fresh .cmp') };
    });
    return true;
  })()`);
  const apple = await app.run(`/mac|iphone|ipad|ipod/i.test((navigator.platform || '') + ' ' + (navigator.userAgent || ''))`);
  step(apple ? "⌘N" : "Ctrl+N");
  await press(app, "n", "KeyN", 78, apple ? 4 : 2);
  const after = await app.until(`window.__afterNew`, 5_000);
  assert.equal(after.prevented, true, `the app took the press: ${J(after)}`);
  await app.until(`location.hash.includes('new') && !!document.querySelector('.th.fresh')`, 10_000).catch(async (e) => {
    throw new Error(`${e.message}: ${J(await app.run(STATE))}`);
  });
  return after;
}

/** Shows What's New's newer release by itself, once the key press is a moment past (`INPUT_QUIET_MS`). */
async function whatsNewByItself(app) {
  await sleep(1_200);
  assert.equal(await app.run(`__pill.whatsNew.auto(${J(feedAt("1.6.0"))}, { updatedFrom: null })`), "show");
}

test("⌘N on a mouse's screen: the new discussion's words take the focus themselves, marked as given on their own, until a letter is typed", async (t) => {
  const app = await openApp({ hover: true, signal: t.signal });
  try {
    assert.equal(await app.run(`matchMedia('(pointer: fine)').matches`), true, "a fine pointer");
    await cmdNFromThread(app);

    step("the focus in the new discussion's words, marked");
    await app.until(`(() => { const b = ${FRESH_BOX}; return !!b && b.hasAttribute('data-autofocused') && b.contains(document.activeElement); })()`, 10_000).catch(async (e) => {
      throw new Error(`${e.message}: ${J(await app.run(STATE))}`);
    });
    await sleep(300);
    const settled = await app.run(STATE);
    assert.equal(settled.inFresh, true, J(settled));
    assert.equal(settled.marked, true, `the mark stays while untouched: ${J(settled)}`);

    step("What's New by itself is not held: no one is typing");
    await whatsNewByItself(app);
    await app.until(`!!document.querySelector(${J(WN_SHEET)})`, 10_000).catch(async (e) => {
      throw new Error(`What's New held as if the member typed: ${e.message}: ${J(await app.run(STATE))}`);
    });
    await press(app, "Escape", "Escape", 27);
    await app.until(`!document.querySelector(${J(WN_SHEET)})`, 10_000);
    await app.until(`(() => { const b = ${FRESH_BOX}; return !!b && b.hasAttribute('data-autofocused') && b.contains(document.activeElement); })()`, 10_000).catch(async (e) => {
      throw new Error(`the words back, still marked: ${e.message}: ${J(await app.run(STATE))}`);
    });

    step("a letter typed: the words are the member's, the mark gone");
    await press(app, "h", "KeyH", 72, 0, "h");
    await app.until(`!${FRESH_BOX}.hasAttribute('data-autofocused')`, 5_000).catch(async (e) => {
      throw new Error(`${e.message}: ${J(await app.run(STATE))}`);
    });
    const typed = await app.run(`(() => { const a = document.activeElement; return { inFresh: !!a?.closest('.th.fresh .cmp'), words: (a?.value ?? a?.textContent ?? '').trim() }; })()`);
    assert.deepEqual(typed, { inFresh: true, words: "h" }, J(typed));
  } finally {
    await app.close();
  }
});

test("⌘N on a touch screen with a keyboard (an iPad): the same press puts the focus in the new discussion's words at once, unmarked", async (t) => {
  const app = await openApp({ width: 1194, height: 834, signal: t.signal });
  try {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const pointer = await app.run(`['(any-hover: hover)', '(any-hover: none)', '(pointer: fine)', '(pointer: coarse)'].filter((q) => matchMedia(q).matches).join(' ')`);
    assert.equal(await app.run(`matchMedia('(pointer: coarse)').matches`), true, `a coarse pointer: ${pointer}`);
    const after = await cmdNFromThread(app);

    step("focused inside the press, and never marked");
    assert.equal(after.fresh, true, `the new discussion drawn inside the press: ${J(after)}`);
    assert.equal(after.inFresh, true, `the focus in its words inside the press: ${J(after)}`);
    await sleep(300);
    const settled = await app.run(STATE);
    assert.equal(settled.inFresh, true, J(settled));
    assert.equal(settled.marked, false, `a touch screen's focus is not given on its own: ${J(settled)}`);

    step("What's New by itself waits, as for anyone's typing");
    await whatsNewByItself(app);
    await sleep(2_500);
    assert.equal(await app.run(`!!document.querySelector(${J(WN_SHEET)})`), false, `What's New came up over focused words: ${J(await app.run(STATE))}`);

    step("a letter typed: still the member's, still unmarked");
    await press(app, "h", "KeyH", 72, 0, "h");
    await sleep(200);
    const typed = await app.run(`(() => { const a = document.activeElement; return { inFresh: !!a?.closest('.th.fresh .cmp'), marked: !!${FRESH_BOX}?.hasAttribute('data-autofocused'), words: (a?.value ?? a?.textContent ?? '').trim() }; })()`);
    assert.deepEqual(typed, { inFresh: true, marked: false, words: "h" }, J(typed));
  } finally {
    await app.close();
  }
});
