// A board channel's Options popover (Tree.tsx `.ab-menu`, Pin / Mute / Archive) under a finger: 44px rows on an iPad
// by touch, where tablet-touch.css's `[role=menu] .mi` never reaches this popover's `.ab-mi` rows, and on a phone's
// frame, by touch or with a mouse; a desktop mouse keeps the compact 32 (app.css).
// The Settings combobox's options (`.spk-o`) take theirs under a coarse pointer in detail-pages.css, measured at 834
// coarse and fine in integrations-ui.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;

/** Opens #dev/hub's Options on the board; returns each row's label and height, and whether the popover lies inside the window. */
async function boardOptions(app) {
  const project = app.world.projects[0];
  await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "board" } })`);
  await app.until(`document.querySelectorAll('.s10m .ab-log .ab-row').length > 5`, 15_000);
  // A narrow board keeps its tree as a sheet behind the menu button: open it first, as a finger does.
  if (await app.run(`getComputedStyle(document.querySelector('.s10m .ab-tree')).visibility === 'hidden'`)) {
    await app.run(`document.querySelector('.s10m .ab-bar .ab-ib[aria-controls=ab-tree]').click()`);
    await app.until(`getComputedStyle(document.querySelector('.s10m .ab-tree')).visibility === 'visible'`);
  }
  const more = `document.querySelector('.s10m .ab-more[aria-label="Options for #dev/hub"]')`;
  await app.until(`!!${more}`, 10_000);
  await app.run(`${more}.click()`);
  await app.until(`document.querySelectorAll('.ab-menu[data-open] .ab-mi').length >= 3`, 10_000);
  await app.until(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`, 5_000);
  return app.run(`(() => {
    const m = document.querySelector('.ab-menu[data-open]').getBoundingClientRect();
    return {
      phn: !!document.querySelector('.app.r27.phn'),
      rows: [...document.querySelectorAll('.ab-menu[data-open] .ab-mi')].map((e) => ({ label: e.textContent.trim(), h: Math.round(e.getBoundingClientRect().height * 10) / 10 })),
      inside: m.left >= -0.5 && m.top >= -0.5 && m.right <= innerWidth + 0.5 && m.bottom <= innerHeight + 0.5,
    };
  })()`);
}

async function byTouch(app) {
  await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  assert.equal(await app.run(`matchMedia('(any-hover: none) and (pointer: coarse)').matches`), true, "the page is a touch screen");
}

/** Pin or Unpin, Mute or Unmute, then Archive: the channel stands unarchived in the seed. */
const three = (m) => m.rows.length === 3 && m.rows[2].label === "Archive";

test("an iPad by touch: a board channel's Options rows are 44px, the popover inside the window", async (t) => {
  const app = await openApp({ width: 834, height: 1194, signal: t.signal });
  try {
    await byTouch(app);
    const m = await boardOptions(app);
    assert.equal(m.phn, false, "the desktop frame, not a phone's");
    assert.ok(three(m), J(m));
    assert.deepEqual(m.rows.filter((r) => r.h < 44), [], J(m));
    assert.equal(m.inside, true, J(m));
  } finally {
    await app.close();
  }
});

test("a phone by touch: a board channel's Options rows are 44px", async (t) => {
  const app = await openApp({ width: 390, height: 844, signal: t.signal });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await byTouch(app);
    const m = await boardOptions(app);
    assert.equal(m.phn, true, "a phone's frame");
    assert.deepEqual(m.rows.filter((r) => r.h < 44), [], J(m));
    assert.equal(m.inside, true, J(m));
  } finally {
    await app.close();
  }
});

test("a phone's frame with a mouse: a board channel's Options rows stay 44px, as its other menus' do", async (t) => {
  const app = await openApp({ width: 390, height: 844, hover: true, signal: t.signal });
  try {
    assert.equal(await app.run(`matchMedia('(pointer: coarse)').matches`), false, "a mouse");
    const m = await boardOptions(app);
    assert.equal(m.phn, true, "a phone's frame");
    assert.deepEqual(m.rows.filter((r) => r.h < 44), [], J(m));
  } finally {
    await app.close();
  }
});

test("a desktop with a mouse: a board channel's Options rows keep their compact 32px", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    assert.equal(await app.run(`matchMedia('(any-hover: hover) and (pointer: fine)').matches`), true, "a mouse");
    const m = await boardOptions(app);
    assert.equal(m.phn, false, J(m));
    assert.ok(three(m), J(m));
    assert.deepEqual(m.rows.filter((r) => Math.abs(r.h - 32) >= 0.5), [], J(m));
    assert.equal(m.inside, true, J(m));
  } finally {
    await app.close();
  }
});
