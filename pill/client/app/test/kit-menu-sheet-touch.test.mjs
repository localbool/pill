// The kit's menu on a phone is a sheet of rows from the foot (kit/Menu.tsx). Under a finger alone (no hover, a coarse
// pointer) the library places that sheet itself with its scroll-snap driver: under the screen inside a scrolling
// viewport (an inline `top`), then snapped up into view. A pin of our own there (`inset ... !important`) overrides that
// `top` and the snap lifts the sheet off the foot, to the top of the screen. Here a wiki doc's More opens on a phone
// under a finger and with a mouse, and on each the sheet must rest on the foot, its top on screen, placed by the
// library's own `top` under the finger.
//
// MENU_SHOTS=<dir>: pictures of the open menu at a computer's 1440x900 with a mouse, an iPad's 834x1194 and a phone's
// 390x844 with a finger, in Ink (dark) and Paper (light), as small JPEGs for the visual audit.
//
// CHROME=… node --test test/kit-menu-sheet-touch.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const hubCmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const SLUG = "runbooks/deploy";
const TITLE = "Deploy runbook";
const DOC_READY = `document.getElementById('wk-dt')?.textContent === ${J(TITLE)}`;
const ITEMS = `document.querySelectorAll('.u-menu .u-menu-i').length`;
/** Where the open menu is drawn, and who placed it. */
const PLACE = `(() => {
  const m = document.querySelector('.u-menu');
  if (!m) return null;
  const r = m.getBoundingClientRect();
  return {
    sheet: m.classList.contains('u-menu-sheet'),
    presentation: m.getAttribute('data-presentation'),
    driver: m.getAttribute('data-driver'),
    top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height,
    vh: innerHeight, vw: innerWidth,
    inlineTop: m.style.top, computedTop: getComputedStyle(m).top, computedBottom: getComputedStyle(m).bottom,
    items: m.querySelectorAll('.u-menu-i').length,
  };
})()`;

/** A phone, a finger: what `(hover: none) and (pointer: coarse)` reads (the library's test for its scroll-snap driver). */
async function finger(app) {
  await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
}

async function openDoc(app, mode = "ink") {
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await app.run(`__pill.go({ project: ${J(app.world.projects[0])}, screen: { kind: "wiki", slug: ${J(SLUG)} } })`);
  await app.until(DOC_READY, 20_000);
}

/** Opens the doc's More and waits for the menu to come to rest (the same place for 400ms): where it rests. */
async function openMore(app) {
  await app.until(`!!document.querySelector('.wk .wk-bar .wk-more')`, 10_000);
  await app.run(`document.querySelector('.wk .wk-bar .wk-more').click()`);
  await app.until(`${ITEMS} > 0`, 10_000);
  const end = Date.now() + 10_000;
  let last = null;
  let still = 0;
  for (;;) {
    const p = await app.run(PLACE);
    if (p && last && Math.abs(p.top - last.top) < 0.5 && Math.abs(p.bottom - last.bottom) < 0.5) {
      if (++still >= 8) return p;
    } else still = 0;
    last = p;
    if (Date.now() > end) throw new Error(`the menu never came to rest: ${J(p)}`);
    await wait(50);
  }
}

async function closeMenu(app) {
  for (const type of ["keyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await app.until(`!(${ITEMS})`, 10_000);
}

function seed(app) {
  const w = hubCmd(app.hub, "wiki.write", { project: app.world.projects[0], slug: SLUG, title: TITLE, summary: "How a release goes out", body: `# ${TITLE}\n\nWhat to check, who to tell and where the logs are.`, expected_version: 0, change_summary: "New doc" });
  assert.ok(w.ok, J(w));
}

/** Resting on the foot: its bottom the screen's, its top on screen. */
function onTheFoot(p, what) {
  assert.ok(p.sheet && p.presentation === "sheet", `${what}: a sheet (${J(p)})`);
  assert.ok(p.items > 0, `${what}: with its rows (${J(p)})`);
  assert.ok(Math.abs(p.bottom - p.vh) <= 1.5, `${what}: its bottom is the screen's (${J(p)})`);
  assert.ok(p.top >= 0, `${what}: its top on screen, not cut (${J(p)})`);
  assert.ok(p.left <= 0.5 && p.right >= p.vw - 0.5, `${what}: the screen's width (${J(p)})`);
}

test("a menu's phone sheet under a finger alone is placed by the library's scroll-snap driver, resting on the foot", async (t) => {
  const app = await openApp({ width: 390, height: 844, signal: t.signal });
  try {
    seed(app);
    await finger(app);
    await openDoc(app);
    assert.equal(await app.run(`matchMedia('(hover: none) and (pointer: coarse)').matches`), true, "the page is a finger alone");
    assert.equal(await app.run(`document.documentElement.dataset.uAt`), "phone");
    const p = await openMore(app);
    console.log(`finger: ${J(p)}`);
    assert.equal(p.driver, "scroll-snap", `the library's scroll-snap driver places it (${J(p)})`);
    // The library's own placement stands: nothing of ours overrides its inline `top`.
    assert.equal(p.computedTop, p.inlineTop, `its top is the library's (${J(p)})`);
    onTheFoot(p, "under a finger");
    await closeMenu(app);
  } finally {
    await app.close();
  }
});

test("a menu's phone sheet with a mouse is placed by the pointer driver and stays pinned to the foot", async (t) => {
  const app = await openApp({ width: 390, height: 844, hover: true, signal: t.signal });
  try {
    seed(app);
    await openDoc(app);
    assert.equal(await app.run(`matchMedia('(hover: none) and (pointer: coarse)').matches`), false, "the page has a mouse");
    const p = await openMore(app);
    console.log(`mouse: ${J(p)}`);
    assert.equal(p.driver, "pointer", `the pointer driver (${J(p)})`);
    onTheFoot(p, "with a mouse");
    await closeMenu(app);
  } finally {
    await app.close();
  }
});

const SHOTS = process.env.MENU_SHOTS;
test("pictures of the open menu: desktop, tablet and phone, Ink and Paper", { skip: !SHOTS && "MENU_SHOTS is not set" }, async (t) => {
  mkdirSync(SHOTS, { recursive: true });
  // Small JPEGs (about 720px wide), for a visual audit carried off the sandbox.
  const DEVICES = [
    { name: "desktop", width: 1440, height: 900, finger: false, scale: 0.25 },
    { name: "tablet", width: 834, height: 1194, finger: true, scale: 0.45 },
    { name: "phone", width: 390, height: 844, finger: true, scale: 0.9 },
  ];
  for (const d of DEVICES) {
    const app = await openApp({ width: d.width, height: d.height, hover: !d.finger, signal: t.signal });
    try {
      seed(app);
      if (d.finger) await finger(app);
      for (const mode of ["ink", "paper"]) {
        await openDoc(app, mode);
        const p = await openMore(app);
        console.log(`shot ${d.name}-${mode}: ${J(p)}`);
        if (d.name === "phone") onTheFoot(p, `${d.name} ${mode}`);
        await wait(300);
        const g = await app.send("Page.captureScreenshot", { format: "jpeg", quality: 55, clip: { x: 0, y: 0, width: d.width, height: d.height, scale: d.scale } });
        writeFileSync(join(SHOTS, `${d.name}-${mode === "ink" ? "dark" : "light"}-wiki-more.jpg`), Buffer.from(g.data, "base64"));
        await closeMenu(app);
      }
    } finally {
      await app.close();
    }
  }
});
