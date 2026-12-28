// A dialog opened, closed and opened again in the app: drawn whole each time, one deep, with the focus in it. ui-sdk's
// 0.1.0-beta.26 nests a dialog in itself where its content comes by the signal that opens it: from its second opening
// (its first, where the page starts without it) only its frame was drawn, and the page said "Maximum call stack size
// exceeded". The setup guide, How priority works, and Settings' confirmation. The shape itself: dialog-reopen-static.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp, rows } from "./browser.mjs";

const J = JSON.stringify;

test("the guide, How priority works and a confirmation, each opened three times", async (t) => {
  const app = await openApp({ listen: true, signal: t.signal });
  try {
    const project = app.world.projects[0];
    const harness = rows(app.hub, "harness").find((h) => h.state !== "available")?.name;
    assert.ok(harness, "a harness that is added");
    const info = `document.querySelector(".col section[aria-label='Outcomes'] .cl-h .pri-i")`;
    const remove = `document.querySelector('.us-page .hx-rm button')`;
    const DIALOGS = [
      { name: "the setup guide", at: ".onb", holds: "#onb-h", open: () => app.run(`(__pill.onboarding.open('welcome'), true)`), shut: () => app.run(`(__pill.onboarding.close(), true)`) },
      {
        name: "How priority works",
        at: ".prd",
        holds: ".pri-st > li:nth-child(3)",
        before: () => app.run(`(__pill.go({ project: ${J(project)}, screen: { kind: "none" } }), true)`),
        open: async () => {
          await app.until(`!!${info}`, 15_000);
          await app.run(`${info}.click()`);
          await app.until(`!!document.querySelector('.pri-pop .lk')?.getBoundingClientRect().width`);
          await app.run(`document.querySelector('.pri-pop .lk').click()`);
        },
        shut: () => app.run(`document.querySelector('.prd .nph .ib').click()`),
      },
      {
        name: "Settings' confirmation",
        at: ".pcf",
        holds: "[data-cancel]",
        before: () => app.run(`(__pill.go({ project: null, screen: { kind: "settings-page", area: "models", path: [${J(harness)}] } }), true)`),
        open: async () => {
          await app.until(`!!${remove}`, 15_000);
          await app.run(`(${remove}.focus(), ${remove}.click())`);
        },
        shut: () => app.run(`document.querySelector('.pcf [data-cancel]').click()`),
      },
    ];
    for (const d of DIALOGS) {
      await d.before?.();
      for (const time of [1, 2, 3]) {
        const what = `${d.name}, opening ${time}`;
        const still = await app.run(`document.querySelectorAll('[inert]').length`);
        await d.open();
        await app.until(`!!document.querySelector(${J(`${d.at} ${d.holds}`)})?.getClientRects().length`, 15_000).catch(() => assert.fail(`${what}: its content was never drawn`));
        await app.until(`!!document.activeElement?.closest(${J(d.at)})`, 5_000).catch(() => assert.fail(`${what}: the focus is not in it`));
        assert.deepEqual(await app.run(`[...document.querySelectorAll(${J(d.at)})].map((e) => getComputedStyle(e).getPropertyValue('--dialog-stack').trim())`), ["0"], `${what}: one, with none inside it`);
        // The last time by the keyboard, which only the newest of what is open answers.
        if (time < 3) await d.shut();
        else for (const type of ["keyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
        await app.until(`!document.querySelector(${J(d.at)}) && document.querySelectorAll('[inert]').length <= ${still}`, 10_000).catch(() => assert.fail(`${what}: it never closed, or left the page inert`));
      }
      assert.deepEqual(app.said.filter((s) => /Maximum call stack|RangeError/.test(s.text)).map((s) => s.text.slice(0, 300)), [], d.name);
    }
  } finally {
    await app.close();
  }
});
