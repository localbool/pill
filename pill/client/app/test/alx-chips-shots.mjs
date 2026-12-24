#!/usr/bin/env node
// The chips under a creating call's line, wrapped (`.al .alx`; Step 0 spec waves/active #45263; UI Quality Gate, layer
// 3): the real app on a real hub, three closed tasks filed by one line (alx-chips.mjs). Shot at 2x:
//   before-*      the coarse rules as they stood (21.5px chips, rows 20px apart), laid over the built CSS;
//   after-*       the committed fix (36px chips, rows 8px apart under a finger; a mouse's 6px rows untouched);
//   preview-opt-b the owner's other choice to compare (32px chips, rows 12px apart), laid over for this shot only.
// Each with its measure beside it in manifest.json (alx-chips.mjs GEOMETRY), the coarse or desktop contract checked.
//
//   CHROME=/path/to/chrome node test/alx-chips-shots.mjs --out /tmp/alx-shots [--stamp "<branch> <sha>"]
//
// Exits 1 when an after-shot breaks its contract (its shots are written first).

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openApp } from "./browser.mjs";
import { ALX, GEOMETRY, OPTION_B_CSS, PRE_FIX_CSS, TRACKPAD_FLAGS, VIEWS, coarseBroken, desktopBroken, openAlx, seedAlx } from "./alx-chips.mjs";

const argv = process.argv.slice(2);
const arg = (flag, fallback) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : fallback);
const OUT = arg("--out", "/tmp/alx-shots");
const STAMP = arg("--stamp", "");
mkdirSync(OUT, { recursive: true });
const J = JSON.stringify;
const view = (name) => VIEWS.find((v) => v.name === name);
const manifest = { stamp: STAMP, shots: [], failures: [] };

async function shot(app, seed, file, v, { mode, css = "", kind }) {
  await openAlx(app, seed, v, { mode, css });
  const g = await app.run(GEOMETRY(seed.tasks));
  // The chips' line marked for the eye of whoever compares, never drawn: its box, in the manifest.
  const box = await app.run(`(() => { const r = (${ALX(seed.tasks)}).getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; })()`);
  await app.shot(join(OUT, file));
  const broken = kind === "after" ? (v.touch ? coarseBroken(g) : desktopBroken(g)) : [];
  manifest.shots.push({ file, view: v.name, viewport: `${v.width}x${v.height}`, pointer: v.trackpad ? "trackpad" : v.touch ? "finger" : "mouse", mode, kind, box, rowGap: g.rowGap, colGap: g.colGap, rows: g.rows, heights: g.chips.map((c) => c.h), gaps: g.gaps, pitch: g.pitch, probes: g.chips.map((c) => `${c.up}/${c.down}`), overflow: g.overflow, broken });
  if (broken.length) manifest.failures.push({ file, broken });
  console.log(`shot: ${file} rows ${J(g.rows)} heights ${J(g.chips.map((c) => c.h))} gaps ${J(g.gaps)} pitch ${J(g.pitch)}${broken.length ? ` BROKEN ${J(broken)}` : ""}`);
}

// The iPad with its trackpad, in a Chrome of its own (its pointer is said at launch), on a hub of its own.
const pad = await openApp({ chrome: TRACKPAD_FLAGS });
try {
  const seed = await seedAlx(pad);
  const v = view("ipad-trackpad");
  await shot(pad, seed, "before-ipad-trackpad-dark.png", v, { mode: "ink", css: PRE_FIX_CSS, kind: "before" });
  await shot(pad, seed, "after-ipad-trackpad-dark.png", v, { mode: "ink", kind: "after" });
  await shot(pad, seed, "preview-opt-b-32x12-ipad-trackpad-dark.png", v, { mode: "ink", css: OPTION_B_CSS, kind: "preview" });
  await shot(pad, seed, "after-ipad-trackpad-light.png", v, { mode: "paper", kind: "after" });
} finally {
  await pad.close();
}

// A mouse first (its launch flags hover), then a finger (touch emulation) on the same Chrome and hub.
const app = await openApp({ hover: true });
try {
  const seed = await seedAlx(app);
  for (const mode of ["ink", "paper"]) {
    const theme = mode === "ink" ? "dark" : "light";
    await shot(app, seed, `after-desktop-${theme}.png`, view("desktop"), { mode, kind: "after" });
  }
  for (const mode of ["ink", "paper"]) {
    const theme = mode === "ink" ? "dark" : "light";
    await shot(app, seed, `after-tablet-portrait-${theme}.png`, view("tablet-portrait"), { mode, kind: "after" });
    if (mode === "ink") await shot(app, seed, "before-phone-dark.png", view("phone"), { mode, css: PRE_FIX_CSS, kind: "before" });
    await shot(app, seed, `after-phone-${theme}.png`, view("phone"), { mode, kind: "after" });
  }
} finally {
  await app.close();
}

writeFileSync(join(OUT, "manifest.json"), J(manifest, null, 2));
console.log(`ALX_SHOTS ${manifest.shots.length} shots, ${manifest.failures.length} broken`);
process.exit(manifest.failures.length ? 1 : 0);
