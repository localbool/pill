// A settings page opened straight at its address, in a browser that holds the copy already: a provider's page and Pair a
// device stay where they were opened, load after load. The catch-up of such a load ends in a moment, often before the
// device's copy is read whole; the accounts not read yet were taken for none, and the page went back to Models.
// `FRESH_LOADS`: how many loads of the provider's page, 24 when not said; a third as many of Pair a device.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";

const LOADS = Math.max(1, Number(process.env.FRESH_LOADS) || 24);
const TITLE = `(document.querySelector('.us-page #us-t, .pjp .u-bar-t')?.textContent ?? '').trim()`;

test("a provider's page and Pair a device, opened at their address, are never sent on", { timeout: 175_000 }, async (t) => {
  const app = await openApp({ realistic: true, width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    // The first load's copy saved, so the loads after it start from the device's.
    await app.until(`typeof __pill !== 'undefined' && __pill.the().status?.caughtUp === true`, 30_000);
    await new Promise((r) => setTimeout(r, 3_000));
    let n = 0;
    const load = async (hash) => {
      const at = ++n;
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?load=${at}${hash}` });
      await app.until(`location.search.includes('load=${at}') && typeof __pill !== 'undefined' && __pill.the().status?.whole === true && __pill.the().status.caughtUp === true && !!${TITLE}`, 20_000);
      await new Promise((r) => setTimeout(r, 400));
      return app.run(`({ hash: location.hash, title: ${TITLE}, joined: !!document.querySelector('.ppj') })`);
    };
    const went = [];
    for (const [hash, title, times] of [["#/settings/models/provider/OpenRouter", "OpenRouter", LOADS], ["#/settings/devices/pair", "Pair a device", Math.ceil(LOADS / 3)]]) {
      let stayed = 0;
      for (let i = 0; i < times; i++) {
        const now = await load(hash);
        // Pair a device takes no device it held already for one just paired (`.ppj`).
        if (now.hash === hash && now.title === title && !now.joined) stayed++;
        else went.push(now);
      }
      console.log(`fresh loads: ${stayed}/${times} stayed on ${hash}`);
    }
    assert.deepEqual(went, []);
  } finally {
    await app.close();
  }
});
