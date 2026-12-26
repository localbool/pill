// The hub's notice of a new device, in the real app against a real hub: the device is signed out from it.
// With NEW_DEVICE_SHOTS=<folder> it keeps pictures of each sheet.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, rows } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const SHOTS = process.env.NEW_DEVICE_SHOTS ? resolve(process.env.NEW_DEVICE_SHOTS) : null;
const SHEET = ".u-sheet.mbi-sheet";
const CONFIRM = ".u-sheet.u-confirm";

function pair(hub, name, n) {
  cmd(hub, "device.pair", { name, public_key: `sha256:${n.toString(16).padStart(2, "0").repeat(32)}` });
  const device = rows(hub, "device").find((d) => d.name === name);
  const notice = rows(hub, "notice").find((x) => x.key === `new-device:${device.id}`);
  assert.ok(notice, `${name} is told of`);
  return { device: device.id, notice: notice.id };
}

test("a new device is signed out from its notice, on a desktop and a phone", { timeout: 240_000 }, async (t) => {
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const app = await openApp({ width: 1200, height: 900, hover: true, signal: t.signal });
  const button = (sheet, word) => `[...document.querySelectorAll('${sheet} button')].find((b) => b.textContent.trim() === ${J(word)})`;
  const press = async (sheet, word) => {
    await app.until(`!!${button(sheet, word)}`, 10_000);
    await app.run(`(${button(sheet, word)}.click(), true)`);
  };
  const shot = async (name) => {
    if (!SHOTS) return;
    await new Promise((r) => setTimeout(r, 700));
    await app.shot(join(SHOTS, `${name}.png`));
  };
  try {
    for (const [size, width, height] of [["desktop", 1200, 900], ["phone", 390, 844]]) {
      const phone = size === "phone";
      const { device, notice } = pair(app.hub, `Pixel ${size}`, phone ? 0x72 : 0x71);
      await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: phone });
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=ink` });
      await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
      await app.run(`(window.__pill.go({ project: null, screen: { kind: "needs" } }), true)`);
      if (phone) {
        await app.until(`!!document.querySelector('.main.mbi #mbi-tab-notices')`, 20_000);
        await app.run(`(document.querySelector('.main.mbi #mbi-tab-notices').click(), true)`);
      }
      const face = phone ? `document.querySelector('li.mbi-no[data-notice-id=${J(notice)}] > .mbi-face')` : `document.querySelector('li.akno[data-notice-id=${J(notice)}] > .akno-face')`;
      await app.until(`!!${face}`, 20_000);
      await app.run(`(${face}.click(), true)`);
      await app.until(`!!${button(SHEET, "Sign out device")}`, 10_000);
      assert.match(await app.run(`document.querySelector('${SHEET}').textContent`), new RegExp(`A new device signed in.*Pixel ${size} is signed in as`, "s"));
      await shot(`${size}-notice`);
      await press(SHEET, "Sign out device");
      await app.until(`document.querySelector('${CONFIRM}')?.textContent.includes(${J(`Sign out Pixel ${size}?`)})`, 10_000);
      assert.equal(rows(app.hub, "device").find((d) => d.id === device).revoked, false, "asked first");
      await shot(`${size}-confirm`);
      await press(CONFIRM, "Sign out");
      await app.until(`!document.querySelector('${SHEET}') && !document.querySelector('${CONFIRM}') && !${face}`, 15_000);
      await shot(`${size}-after`);
      assert.equal(rows(app.hub, "device").find((d) => d.id === device).revoked, true, "signed out");
      assert.equal(rows(app.hub, "notice").find((x) => x.id === notice).past, true, "and its notice is put away");
    }
  } finally {
    await app.close();
  }
});
