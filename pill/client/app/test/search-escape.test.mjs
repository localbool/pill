// Escape in ⌘K Search (UX-39, waves/active #32918), pressed for real in Chrome on the desktop (a mouse) and the phone
// (a finger), Dark and Light: one Escape in the empty field closes the search; with words, the first clears them and
// the search stays, the next closes it; the project list open, Escape closes the list and the search stays.
//
//   CHROME=/path/to/chrome node --test test/search-escape.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const OPEN = `!!document.querySelector('.srw .pcm')`;
const FIELD = `document.querySelector('.srw .pcm input')`;

async function key(app, k, { code = k, keyCode = 0, modifiers = 0, text } = {}) {
  await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: k, code, windowsVirtualKeyCode: keyCode, modifiers });
  if (text) await app.send("Input.dispatchKeyEvent", { type: "char", key: k, text, modifiers });
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: keyCode, modifiers });
}
const escape = (app) => key(app, "Escape", { code: "Escape", keyCode: 27 });
async function openSearch(app) {
  await key(app, "k", { code: "KeyK", keyCode: 75, modifiers: 2 });
  await app.until(OPEN, 10_000);
  await wait(200);
  await app.run(`(${FIELD}?.focus(), true)`);
  assert.equal(await app.run(`document.activeElement === ${FIELD}`), true, "the field holds the focus");
}

const VIEWS = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "phone", width: 390, height: 844, finger: true },
];

test("⌘K Search: one Escape closes it empty; with words the first clears and the next closes; the project list closes first", { timeout: 300_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, scale: 1, signal: t.signal });
  try {
    for (const v of VIEWS) {
      await app.send("Emulation.setDeviceMetricsOverride", { width: v.width, height: v.height, deviceScaleFactor: 1, mobile: v.finger });
      await app.send("Emulation.setTouchEmulationEnabled", v.finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
      for (const mode of ["ink", "paper"]) {
        const what = `${v.name} ${mode}`;
        await app.send("Page.navigate", { url: "about:blank" });
        await wait(150);
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.scr')`, 45_000);
        await wait(500);

        await openSearch(app);
        await escape(app);
        await wait(300);
        assert.equal(await app.run(OPEN), false, `${what}: one Escape in the empty field closes the search`);

        await openSearch(app);
        await key(app, "a", { code: "KeyA", keyCode: 65, text: "a" });
        await wait(200);
        assert.equal(await app.run(`${FIELD}?.value`), "a", `${what}: the word is typed`);
        await escape(app);
        await wait(300);
        assert.deepEqual(await app.run(`({ open: ${OPEN}, value: ${FIELD}?.value ?? null })`), { open: true, value: "" }, `${what}: the first Escape clears the words, the search stays`);
        await escape(app);
        await wait(300);
        assert.equal(await app.run(OPEN), false, `${what}: the next Escape closes it`);

        // The project list (the desktop's field row; the phone's filter row): Escape closes the list, the search stays.
        await openSearch(app);
        await app.run(`(document.querySelector('.srw .spj-b')?.click(), true)`);
        await app.until(`!!document.querySelector('.srw .spj-l')`, 5_000);
        await app.until(`!!document.activeElement?.closest('.srw .spj-l')`, 5_000);
        await escape(app);
        await wait(300);
        assert.deepEqual(await app.run(`({ list: !!document.querySelector('.srw .spj-l'), open: ${OPEN} })`), { list: false, open: true }, `${what}: Escape closes the project list first`);
        await app.run(`(${FIELD}?.focus(), true)`);
        await escape(app);
        await wait(300);
        assert.equal(await app.run(OPEN), false, `${what}: then one Escape in the empty field closes the search`);
      }
    }
  } finally {
    await app.close();
  }
});
