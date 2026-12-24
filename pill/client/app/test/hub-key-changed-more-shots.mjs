#!/usr/bin/env node
// Phone More → Health with the hub's key changed (UI Quality Gate, layer 3; Wave M2 follow-up #21727 M1/M2): Phone
// (390x844, finger) in Dark (ink) and Light (paper). Not a test of its own: pictures for the Step 3 audit, with the
// facts each one stands on checked as it is taken.
//
// The key change is the real one: the screen is paired with the demo hub, learns its keys, then its kept `hpk_` key
// is put back as another hub's and the page loads again, so the engine hears the hub say a key it does not keep
// (`hubKeyChanged`, the way it was paired by). Nothing of `pill.hub` is printed.
//
// Shots: (1) More, Health saying "Hub key changed"; (2) Health open in the sheet, its "Hub key · Changed · Review"
// row. Then, standing on Settings → Devices → Connections already, More → Health → Review: the sheet closes although
// the address does not change (MoreSheet's `onReview`), and the page is still Connections with its Trust.
//
// Each shot is the whole phone at 1x as JPEG; `--pack` prints them as `===SHOT_BEGIN:<name>.jpg===`, base64, then
// `===SHOT_END:<name>.jpg===`, so they outlive the job's sandbox in its output.
//
//   CHROME=/path/to/chrome node test/hub-key-changed-more-shots.mjs --out /tmp/hkc-shots [--pack]

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openApp } from "./browser.mjs";

const argv = process.argv.slice(2);
const arg = (flag, fallback) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : fallback);
const OUT = arg("--out", "/tmp/hkc-shots");
const PACK = argv.includes("--pack");
mkdirSync(OUT, { recursive: true });
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OTHER = "hpk_ffffffffffffffffffff";
const FRAME = { width: 390, height: 844 };

const app = await openApp({ width: FRAME.width, height: FRAME.height, scale: 1 });
const base = `http://127.0.0.1:${app.port}/`;
const settle = () => app.run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
const facts = [];
const bad = [];
const check = (what, ok) => {
  facts.push(`${ok ? "ok" : "FAIL"}: ${what}`);
  if (!ok) bad.push(what);
};
const MORE = `[...document.querySelectorAll('.u-dock .u-dock-b')].find((b) => /^More\\b/.test(b.getAttribute('aria-label') ?? ''))`;
const REVIEW = `[...document.querySelectorAll('.u-more .hl.bad button')].find((b) => b.textContent.trim() === 'Review')`;

async function shot(name) {
  await settle();
  await sleep(400);
  const g = await app.send("Page.captureScreenshot", { format: "jpeg", quality: 70, clip: { x: 0, y: 0, width: FRAME.width, height: FRAME.height, scale: 1 } });
  writeFileSync(join(OUT, `${name}.jpg`), Buffer.from(g.data, "base64"));
  console.log(`shot: ${name}`);
}

await app.send("Emulation.setDeviceMetricsOverride", { width: FRAME.width, height: FRAME.height, deviceScaleFactor: 1, mobile: true });
await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });

for (const [mode, theme] of [["ink", "dark"], ["paper", "light"]]) {
  await app.send("Page.navigate", { url: `${base}?mode=${mode}` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  // Paired and welcomed: the hub's key kept. Then kept as another hub's, and loaded again.
  await app.until(`(() => { try { return /^hpk_/.test(JSON.parse(localStorage.getItem('pill.hub')).keys?.hub ?? ''); } catch { return false; } })()`, 30_000);
  await app.run(`(() => { const c = JSON.parse(localStorage.getItem('pill.hub')); c.keys = { ...c.keys, hub: ${J(OTHER)} }; localStorage.setItem('pill.hub', JSON.stringify(c)); return true; })()`);
  await app.send("Page.navigate", { url: `${base}?mode=${mode}` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.u-dock') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await app.until(`!!document.querySelector('.u-dock-dot') && /Hub key changed/.test((${MORE})?.getAttribute('aria-label') ?? '')`, 30_000);
  check(`${theme}: coarse pointer`, await app.run(`matchMedia('(pointer: coarse)').matches`));
  check(`${theme}: the dot on More`, await app.run(`!!document.querySelector('.u-dock-dot')`));

  // (1) More, Health saying the key changed.
  await app.run(`${MORE}.click()`);
  await app.until(`!!document.querySelector('.u-more .u-more-health')`, 10_000);
  const said = await app.run(`document.querySelector('.u-more .u-more-health .u-more-v')?.textContent ?? ''`);
  check(`${theme}: Health says "Hub key changed" (${J(said)})`, said === "Hub key changed");
  await shot(`01-more-hubkeychanged-phone-${theme}`);

  // (2) Health open in the sheet.
  await app.run(`document.querySelector('.u-more .u-more-health').click()`);
  await app.until(`!!(${REVIEW})`, 10_000);
  await shot(`02-more-health-hubkeychanged-phone-${theme}`);

  // From Home, Review closes the sheet and opens Connections.
  await app.run(`(${REVIEW}).click()`);
  await app.until(`!document.querySelector('.u-more') && /settings\\/devices\\/connections/.test(location.hash)`, 10_000).then(
    () => check(`${theme}: Review from Home closes More and opens Connections`, true),
    () => check(`${theme}: Review from Home closes More and opens Connections`, false),
  );

  // Already on Connections: the same Review must close the sheet though the address stays (#21727 M1).
  await app.run(`${MORE}.click()`);
  await app.until(`!!document.querySelector('.u-more .u-more-health')`, 10_000);
  await app.run(`document.querySelector('.u-more .u-more-health').click()`);
  await app.until(`!!(${REVIEW})`, 10_000);
  const was = await app.run(`location.hash`);
  await app.run(`(${REVIEW}).click()`);
  await app.until(`!document.querySelector('.u-more')`, 5_000).then(
    () => check(`${theme}: Review on Connections closes More (address ${was})`, true),
    () => check(`${theme}: Review on Connections closes More (address ${was})`, false),
  );
  await shot(`03-connections-after-review-phone-${theme}`);
  // Leave the device as it was paired: the hub's own key kept again for the next frame.
  await app.run(`(() => { const c = JSON.parse(localStorage.getItem('pill.hub')); const k = { ...c.keys }; delete k.hub; c.keys = k; localStorage.setItem('pill.hub', JSON.stringify(c)); return true; })()`);
}

writeFileSync(join(OUT, "facts.txt"), facts.join("\n") + "\n");
for (const f of facts) console.log(`fact: ${f}`);
await app.close();
if (PACK) {
  const { readdirSync } = await import("node:fs");
  for (const f of readdirSync(OUT).filter((n) => n.endsWith(".jpg")).sort()) {
    process.stdout.write(`===SHOT_BEGIN:${f}===\n${readFileSync(join(OUT, f)).toString("base64")}\n===SHOT_END:${f}===\n`);
  }
}
if (bad.length) {
  console.error(`hub-key-changed shots: ${bad.length} failed: ${bad.join("; ")}`);
  process.exit(1);
}
