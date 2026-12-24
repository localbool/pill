// Unified Back navigation (spec #31374), live in Chrome: the keyboard's Back and Forward against the toast host and
// an open menu popover. Split from `unified-back-nav.test.mjs` (#49726 N-3) so that file's browser-free tests run in
// CI's "Web app unit tests (no browser)" step; this one runs in `npm test`, where Chrome and a built hub are.

import { test } from "node:test";
import assert from "node:assert/strict";

test("live: after a toast, Cmd+[ still steps back; an open menu popover still takes it", { skip: !process.env.CHROME && "CHROME is not set" }, async (t) => {
  const { openApp } = await import("./browser.mjs");
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  const cmd = async (key, code, vk) => {
    for (const type of ["rawKeyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: 4 });
  };
  try {
    await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
    for (const kind of ["needs", "runs"]) await app.run(`__pill.go({ project: null, screen: { kind: ${JSON.stringify(kind)} } })`);
    await app.until(`location.hash === '#/runs'`, 15_000);
    await app.run(`__pill.toast("Copied")`);
    await app.until(`!!document.querySelector('.u-toasts:popover-open')`, 10_000);
    await cmd("[", "BracketLeft", 219);
    await app.until(`location.hash === '#/inbox'`, 10_000).catch(async () => assert.fail(`Cmd+[ did nothing with the toast host open: ${await app.run("location.hash")}`));
    await cmd("]", "BracketRight", 221);
    await app.until(`location.hash === '#/runs'`, 10_000).catch(async () => assert.fail(`Cmd+] did nothing with the toast host open: ${await app.run("location.hash")}`));
    // A real popover the member is in (a menu, drawn): the keys are its own.
    await app.run(`(() => { const m = document.createElement('div'); m.id = 'lint-menu'; m.setAttribute('popover', 'auto'); m.setAttribute('role', 'menu'); m.textContent = 'Menu'; m.style.cssText = 'width:160px;height:80px'; document.body.append(m); m.showPopover(); return true; })()`);
    await cmd("[", "BracketLeft", 219);
    await new Promise((r) => setTimeout(r, 600));
    assert.equal(await app.run("location.hash"), "#/runs", "an open menu keeps the keys");
  } finally {
    await app.close();
  }
});
