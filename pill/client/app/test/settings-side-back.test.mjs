// One Back beside Settings, never two (owner visual sign-off on #36130's Back labels: "If there is a back button in
// header we dont need one next to settings"). On a desktop and an iPad, with somewhere to go back to, the sidebar
// header's Back (`Sidebar.tsx`, `.sh-back`) is the one Back, and the list of areas has none beside "Settings", whose
// name then starts where the rows' words do. Opened cold (a link straight to Settings, nothing behind), the header has
// no Back and the list carries its own, out of Settings to Home; and under a finger with the column at its narrowest
// (180) the header still draws its Back (sidebar-ux.css), so there is always exactly one on screen. At 1440x900 with a
// mouse and 834x1194 with a finger.
//
// CHROME=… node --test test/settings-side-back.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const title = `document.querySelector('.us-page #us-t')?.textContent.trim()`;
const headerBack = `document.querySelector('header.sh .sh-back')`;
const sideBack = `document.querySelector('.us-side .us-side-name .u-ib')`;
const shown = (el) => `(() => { const e = ${el}; return !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden'; })()`;
/** The Backs on screen in the sidebar: the header's and the list's, each only while it takes up room. */
const sidebarBacks = `[...document.querySelectorAll('header.sh .sh-back, .us-side .us-side-name [aria-label^="Back"]')].filter((e) => e.getClientRects().length > 0).map((e) => e.classList.contains('sh-back') ? 'header' : 'list')`;
const colW = `Math.round(document.querySelector('.app.r27 > .col')?.getBoundingClientRect().width ?? 0)`;
/** The column's splitter, pressed as a keyboard does (SidebarResize.tsx: End is its widest, ArrowLeft a step in). */
const splitKey = (key, shift = false) => `(() => { const s = document.querySelector('.sb-split'); s.focus(); s.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, shiftKey: ${shift}, bubbles: true, cancelable: true })); return true; })()`;
/** "Settings" and the first row's words: where each starts. */
const starts = `(() => {
  const h = document.querySelector('.us-side .us-side-name > h2');
  const w = document.querySelector('.us-side .us-side-row > span');
  if (!h || !w) return null;
  const r = document.createRange();
  r.selectNodeContents(h);
  return { name: Math.round(r.getBoundingClientRect().left), row: Math.round(w.getBoundingClientRect().left) };
})()`;
const models = { project: null, screen: { kind: "settings-page", area: "models" } };

for (const vp of [
  { name: "1440 fine", width: 1440, height: 900, finger: false },
  { name: "834 coarse", width: 834, height: 1194, finger: true },
]) {
  test(`${vp.name}: one Back beside Settings: the header's with somewhere to go back to, the list's own opened cold`, async (t) => {
    const app = await openApp({ width: vp.width, height: vp.height, signal: t.signal });
    try {
      let loads = 0;
      const load = async (hash, ready, size = vp) => {
        await app.send("Emulation.setDeviceMetricsOverride", { width: size.width, height: size.height, deviceScaleFactor: 0, mobile: false });
        await app.send("Emulation.setTouchEmulationEnabled", vp.finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
        await app.send("Emulation.setEmulatedMedia", { features: vp.finger ? [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] : [{ name: "hover", value: "hover" }, { name: "pointer", value: "fine" }] });
        // A query of its own each time: a new load, never a move inside the one before.
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?load=${++loads}#${hash}` });
        await app.until(`typeof __pill !== 'undefined' && ${ready}`, 30_000);
      };

      // From Home into Settings: the header's Back, and none beside "Settings".
      await load("/", `!!document.querySelector('.col')`);
      assert.equal(await app.run(`matchMedia('(pointer: coarse)').matches`), vp.finger);
      await app.run(`__pill.go(${J(models)}), true`);
      await app.until(`${title} === 'Models' && !!document.querySelector('.us-side .us-side-name > h2')`, 15_000);
      await app.until(shown(headerBack), 10_000);
      assert.equal(await app.run(`${headerBack}.getAttribute('aria-label')`), "Back to Home");
      await app.until(`${J(J(["header"]))} === JSON.stringify(${sidebarBacks})`, 5_000).catch(async () => assert.fail(`one Back on screen, the header's: ${J(await app.run(sidebarBacks))}`));
      assert.equal(await app.run(`!!${sideBack}`), false, "a second Back beside Settings while the header has one");
      // "Settings" starts where the rows' words do ("General", "Models"), not at the list's edge.
      assert.equal(await app.run(`getComputedStyle(document.querySelector('.us-side .us-side-name')).paddingInlineStart`), "12px");
      const at = await app.run(starts);
      assert.ok(at && Math.abs(at.name - at.row) <= 1, `Settings starts with the rows' words: ${J(at)}`);
      // That Back takes the one step home.
      await app.run(`${headerBack}.click()`);
      await app.until(`!location.hash.startsWith('#/settings')`, 10_000);

      // Opened cold, straight to Models: nothing behind, so no header Back, and the list's own Back leads out to Home.
      await load("/settings/models", `${title} === 'Models' && !!document.querySelector('.us-side .us-side-name > h2')`);
      assert.equal(await app.run(`!!${headerBack}`), false, "opened cold, the header has no Back");
      await app.until(shown(sideBack), 10_000);
      assert.deepEqual(await app.run(sidebarBacks), ["list"], "opened cold, one Back on screen: the list's");
      assert.equal(await app.run(`${sideBack}.getAttribute('aria-label')`), "Back to Home");
      // The alignment follows the button: "Settings" beside the list's Back is not pushed in by the 12px it takes alone.
      assert.equal(await app.run(`getComputedStyle(document.querySelector('.us-side .us-side-name')).paddingInlineStart`), "0px");
      await app.run(`${sideBack}.click()`);
      await app.until(`!location.hash.startsWith('#/settings') && !document.querySelector('.us-side')`, 10_000);

      if (vp.finger) {
        // Under a finger on a wide screen with no tablet gap (an iPad Pro on its side, 1366x1024), the column at its
        // narrowest (180): the header is about 204 and still draws its Back beside the buddy (sidebar-ux.css), so the
        // list has none beside "Settings", there and widened and narrowed again; and that Back leads out of Settings.
        await app.run(`(localStorage.setItem('pill.sidebar.width.v1', '180'), true)`);
        await load("/", `!!document.querySelector('.col')`, { width: 1366, height: 1024 });
        await app.run(`__pill.go(${J(models)}), true`);
        await app.until(`${title} === 'Models' && ${colW} === 180`, 15_000);
        const only = async (when) => {
          await app.until(`${J(J(["header"]))} === JSON.stringify(${sidebarBacks})`, 5_000).catch(async () => assert.fail(`${when}, one Back on screen, the header's: ${J(await app.run(sidebarBacks))}`));
          assert.equal(await app.run(`!!${sideBack}`), false, `${when}, no second Back beside Settings`);
          assert.equal(await app.run(`getComputedStyle(document.querySelector('.us-side .us-side-name')).paddingInlineStart`), "12px", `${when}, "Settings" starts with the rows' words`);
        };
        await app.until(shown(headerBack), 10_000);
        await only("narrow under a finger");
        await app.run(splitKey("End"));
        await app.until(`${colW} > 260`, 10_000);
        await only("widened");
        for (let i = 0; i < 12 && (await app.run(colW)) > 180; i++) await app.run(splitKey("ArrowLeft", true));
        await app.until(`${colW} === 180`, 10_000);
        await only("narrowed again");
        await app.run(`${headerBack}.click()`);
        await app.until(`!location.hash.startsWith('#/settings')`, 10_000);
      }
    } finally {
      await app.close();
    }
  });
}
