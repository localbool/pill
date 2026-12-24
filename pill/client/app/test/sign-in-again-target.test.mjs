// A signed-out screen's "Sign in again" under the Health popover's Hub row is a 44px target on any touch screen: a
// tablet's (834 wide, past the phone layout) as well as a phone's; a mouse keeps the button's own 32px. The tests open
// the app on http://127.0.0.1:<port>, which `inDesktop` takes for the desktop window, so the Sidebar never offers the
// button here (`showSignInAgain`): it is set into the real Hub row as the Sidebar draws it, and measured there.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";

/** Opens Health: the sidebar foot's mark where there is a foot; on the phone, the dock's More and its Health row. */
async function openHealth(app) {
  await app.until(`!!document.querySelector('.sft .hm, .u-dock-b[data-tab=more]')`, 20_000);
  if (await app.run(`!!document.querySelector('.sft .hm')`)) return app.run(`document.querySelector('.sft .hm').click()`);
  await app.run(`document.querySelector('.u-dock-b[data-tab=more]').click()`);
  await app.until(`!!document.querySelector('.u-more .u-more-health')`, 20_000);
  await app.run(`document.querySelector('.u-more .u-more-health').click()`);
  await app.until(`!!document.querySelector('.u-more .u-more-hp')`, 20_000);
  // Measured at rest: the sheet rises from the foot (its way in runs a moment), never mid-way up the screen.
  await app.run(`Promise.race([Promise.all(document.getAnimations().filter((a) => a.playState === 'running' && a.effect && a.effect.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => null))), new Promise((r) => setTimeout(r, 3000))]).then(() => true)`);
  await app.until(`(() => { const s = document.querySelector('.u-sheet-in:has(.u-more-hp)')?.getBoundingClientRect(); return !!s && s.bottom <= innerHeight + 0.5 && s.top >= -0.5; })()`, 5_000);
}

/** Opens the Health popover and sets Sign in again into its Hub row, as the Sidebar draws it: its box. */
async function signInAgainBox(app) {
  await openHealth(app);
  await app.until(`!!document.querySelector('.hp .hs[aria-label=Hub] .hl')`, 20_000);
  return app.run(`(() => {
    const row = document.querySelector('.hp .hs[aria-label=Hub] .hl');
    row.classList.add('bad');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn hsi';
    b.textContent = 'Sign in again';
    row.append(b);
    const r = b.getBoundingClientRect();
    return { height: r.height, width: r.width };
  })()`);
}

async function coarse(app) {
  await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
}

for (const [width, height] of [[834, 1194], [1194, 834], [390, 844]]) {
  test(`coarse pointer at ${width}x${height}: Sign in again is at least 44px tall`, async (t) => {
    const app = await openApp({ width, height, signal: t.signal });
    try {
      await coarse(app);
      assert.equal(await app.run(`matchMedia('(pointer:coarse)').matches`), true);
      const h = await signInAgainBox(app);
      assert.ok(h.width > 0, `Sign in again is drawn: ${JSON.stringify(h)}`);
      assert.ok(h.height >= 44, `Sign in again is ${h.height}px tall at ${width}x${height}`);
    } finally {
      await app.close();
    }
  });
}

test("a mouse at 834x1194: Sign in again keeps its own 32px", async (t) => {
  const app = await openApp({ width: 834, height: 1194, signal: t.signal });
  try {
    await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "hover" }, { name: "pointer", value: "fine" }, { name: "any-hover", value: "hover" }, { name: "any-pointer", value: "fine" }] });
    assert.equal(await app.run(`matchMedia('(pointer:coarse)').matches`), false);
    const h = await signInAgainBox(app);
    assert.ok(h.width > 0, `Sign in again is drawn: ${JSON.stringify(h)}`);
    assert.equal(h.height, 32, `Sign in again is ${h.height}px tall under a mouse at 834x1194`);
  } finally {
    await app.close();
  }
});
