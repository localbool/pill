// A `<select>` that opened a sheet takes the focus back on the next frame, never within the tap that closed it (Review 1
// #76750, P2-1): iOS opens a select's menu by itself when it is focused inside a tap. Chrome does not, so what is held
// here is when the focus comes, not the menu. The rule first (`focusNow`, shell/focusBack.ts), then the app on a real hub,
// with a finger: an integration's Machine choice asks "Move", and Cancel gives the choice the focus back.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { load } from "./ts.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const J = JSON.stringify;
const source = (path) => readFileSync(resolve(here, "../src", path), "utf8");

test("focusNow: a button at once; a select, a finger's field, a page still inert or a focus elsewhere are not", async () => {
  const names = ["window", "document", "matchMedia", "HTMLElement", "HTMLSelectElement"];
  const had = Object.fromEntries(names.map((n) => [n, globalThis[n]]));
  const on = {};
  class El {
    isConnected = true;
    inert = false;
    closest(sel) {
      return sel === "[inert]" && this.inert ? this : null;
    }
    matches() {
      return false;
    }
  }
  class Select extends El {}
  let finger = true;
  Object.assign(globalThis, { window: { addEventListener: (type, fn) => (on[type] = fn) }, HTMLElement: El, HTMLSelectElement: Select, matchMedia: (q) => ({ matches: q.includes("coarse") === finger }) });
  try {
    const F = await load("shell/focusBack");
    const body = new El();
    globalThis.document = { body, activeElement: body };
    const editor = Object.assign(new El(), { isContentEditable: true });
    on.pointerdown();
    assert.equal(F.focusNow(new El()), true, "a button");
    assert.equal(F.focusNow(new Select()), false, "a select, by a finger");
    assert.equal(F.raisesKeyboard(new Select()), false, "but it raises no keyboard: it is still given the focus, a frame on");
    assert.equal(F.focusNow(editor), false, "a field, by a finger");
    assert.equal(F.focusNow(Object.assign(new El(), { inert: true })), false, "the page still inert");
    assert.equal(F.focusNow(Object.assign(new El(), { isConnected: false })), false, "off the page");
    finger = false;
    assert.equal(F.focusNow(editor), true, "a field, with a mouse");
    assert.equal(F.focusNow(new Select()), false, "a select, with a mouse too: an iPad's trackpad comes with a finger");
    document.activeElement = new El();
    assert.equal(F.focusNow(new El()), false, "the focus is something else's");
  } finally {
    for (const n of names) if (had[n] === undefined) delete globalThis[n];
      else globalThis[n] = had[n];
  }
});

test("what held the focus goes from an open window: its box, which ui-sdk gives the focus to, counts as nothing held", async () => {
  const names = ["window", "document", "matchMedia"];
  const had = Object.fromEntries(names.map((n) => [n, globalThis[n]]));
  const el = (window, on = true) => ({ isConnected: on, closest: (sel) => (sel === "[role=dialog], [role=alertdialog]" ? window : null) });
  Object.assign(globalThis, { window: { addEventListener() {} }, matchMedia: () => ({ matches: false }) });
  try {
    const F = await load("shell/focusBack");
    const body = el(null);
    const page = { body, activeElement: body };
    globalThis.document = page;
    const box = el(null);
    const under = el(null);
    const field = el(box);
    assert.equal(F.focusAdrift(field), true, "on the page's body");
    page.activeElement = null;
    assert.equal(F.focusAdrift(field), true, "on nothing");
    page.activeElement = el(box, false);
    assert.equal(F.focusAdrift(field), true, "on what is off the page");
    page.activeElement = box;
    assert.equal(F.focusAdrift(field), true, "on the box of the window it stands in");
    assert.equal(F.focusAdrift(undefined), false, "nowhere to compare: a box is a holder");
    page.activeElement = under;
    assert.equal(F.focusAdrift(field), false, "on another window's box");
    page.activeElement = el(box);
    assert.equal(F.focusAdrift(field), false, "on a control beside it, where the member put it");
  } finally {
    for (const n of names) if (had[n] === undefined) delete globalThis[n];
      else globalThis[n] = had[n];
  }
});

test("both ways a closed sheet gives the focus back ask focusNow first, then go on from the next frame", () => {
  assert.match(source("kit/Sheet.tsx"), /queueMicrotask\(\(\) => \{\s*if \(!theirs && focusNow\(to\)\) to\.focus\(\{ preventScroll: true \}\);\s*requestAnimationFrame\(\(\) => step\(frames\)\);\s*\}\);/);
  assert.match(source("settings/Overlay.tsx"), /queueMicrotask\(\(\) => \{\s*if \(focusNow\(to\)\) to\.focus\(\);\s*requestAnimationFrame\(\(\) => tryIt\(frames\)\);\s*\}\);/);
});

const HUB = resolve(here, "../../../target/release/pill-hub");
const hub = (dir, ...args) => JSON.parse(execFileSync(HUB, [...args, "--data", dir], { stdio: ["ignore", "pipe", "pipe"] }).toString());

test("with a finger: Cancel on Move gives the Machine choice the focus a frame on, never within the tap", { timeout: 180_000 }, async (t) => {
  const app = await openApp({ width: 834, height: 1194, signal: t.signal });
  try {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.until(`matchMedia('(pointer: coarse)').matches && !matchMedia('(any-hover: hover)').matches`, 10_000);
    // Kept on a machine that is gone: its page offers the one still here (as integrations-catalog-residuals-shots.mjs).
    const own = hub(app.hub, "get", "rows", J({ kind: "node" })).result.map((r) => r.row).filter((n) => !n.revoked && !n.sandbox);
    const home = own.find((n) => n.name === "Home server");
    assert.ok(home && own.length > 1, J(own.map((n) => n.name)));
    hub(app.hub, "cmd", "integration.connect", J({ integration_id: "ffmpeg", default_node: home.id }));
    hub(app.hub, "cmd", "node.revoke", J({ node: home.id }));
    await app.run(`__pill.go({ project: null, screen: { kind: "settings-page", area: "integrations", path: ["ffmpeg"] } })`);
    const select = `document.querySelector('section[aria-labelledby=int-host] select')`;
    await app.until(`[...(${select}?.options ?? [])].some((o) => !o.disabled && o.value && o.value !== ${select}.value)`, 30_000);
    // Set before the app hears the tap, let go as the next frame starts: the app's own frame comes after it.
    await app.run(`(() => {
      window.__tap = false; window.__took = [];
      window.addEventListener('click', () => { window.__tap = true; requestAnimationFrame(() => (window.__tap = false)); }, true);
      document.addEventListener('focusin', (e) => { if (e.target === ${select}) window.__took.push(window.__tap ? 'in the tap' : 'a frame on'); }, true);
      return true;
    })()`);
    for (let i = 0; i < 3; i++) {
      await app.run(`(() => { const s = ${select}; s.focus(); const o = [...s.options].find((x) => !x.disabled && x.value && x.value !== s.value); s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); window.__took = []; return true; })()`);
      const cancel = `[...document.querySelectorAll('.u-confirm button')].find((b) => b.textContent.trim() === 'Cancel')`;
      const at = await app.until(`(() => { const b = ${cancel}; if (!b || document.activeElement !== b) return false; const r = b.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2; return b.contains(document.elementFromPoint(x, y)) ? { x, y } : false; })()`, 10_000);
      await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
      await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await app.until(`!document.querySelector('.u-confirm') && document.activeElement === ${select}`, 5_000);
      assert.deepEqual(await app.run(`window.__took`), ["a frame on"], `round ${i + 1}`);
    }
  } finally {
    await app.close();
  }
});
