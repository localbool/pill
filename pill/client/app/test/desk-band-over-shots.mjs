#!/usr/bin/env node
// The Desk's band laid over the thread's foot while the reader is scrolled away (UI Quality Gate, layer 3; #43654):
// Desktop (1440x900, mouse), Tablet (834x1194, finger) and Phone (390x844, finger), in Dark (ink) and Light (paper), on
// the real app against a real hub and its seeded long thread. Each frame opens the thread at its end and shoots it, then
// scrolls it up a few screens and shoots the band laid over the thread's foot with Jump to latest; on the tablet and the
// phone, then, a thread of the world's in the mini pill in the bottom corner, lifted clear of the band. With each shot,
// what the page drew: the band laid over or in its row, its height, the thread's scroll padding, the pane's height, and
// whether the mini pill covers Jump to latest.
//
//   CHROME=/path/to/chrome node test/desk-band-over-shots.mjs --out /tmp/desk-over-shots [--stamp "<branch> <sha>"] [--dist <dir>]

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(HERE, "../../../target/release/pill-hub");
const argv = process.argv.slice(2);
const arg = (flag, fallback) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : fallback);
const OUT = arg("--out", "/tmp/desk-over-shots");
const STAMP = arg("--stamp", "");
/** Another build of the app to shoot (the base's, for a before), as `openApp`'s `dist`. */
const DIST = arg("--dist", "");
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);

const FRAMES = [
  { name: "desktop", width: 1440, height: 900, finger: false, mini: false },
  { name: "tablet", width: 834, height: 1194, finger: true, mini: true },
  { name: "phone", width: 390, height: 844, finger: true, mini: true },
];
const MODES = [
  ["ink", "dark"],
  ["paper", "light"],
];
const MSGS = `document.querySelector('.th .msgs')`;
const GAP = `(${MSGS}.scrollHeight - ${MSGS}.scrollTop - ${MSGS}.clientHeight)`;

const app = await openApp({ long: 1, entries: 600, width: 1440, height: 900, hover: true, scale: 1, ...(DIST ? { dist: resolve(DIST) } : {}) });
const id = app.world.long[0];
const other = app.world.threads[0];
for (let i = 0; ; i++) {
  const t = rows(app.hub, "thread").find((x) => x.id === id);
  if (t && Number(t.last_seq ?? 0) > 300 && !t.turn && t.state !== "running") break;
  if (i > 400) throw new Error("the long history was not told in time");
  await sleep(500);
}
const base = `http://127.0.0.1:${app.port}/`;
const manifest = { stamp: STAMP, thread: id, shots: [], notes: [] };

let touched = false;
async function frame(f, mode) {
  if (!f.finger && touched) {
    await app.renew();
    touched = false;
  }
  await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 0, mobile: f.finger, screenWidth: f.width, screenHeight: f.height });
  if (f.finger) {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    touched = true;
  }
  await app.send("Page.navigate", { url: `${base}${mode === "paper" ? "?mode=paper" : ""}` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await app.run(`(__pill.split?.dismiss?.(), __pill.go({ project: __pill.the().row('thread', ${J(id)})?.project ?? null, screen: { kind: "thread", id: ${J(id)} } }), true)`);
  await app.until(`${MSGS} && ${MSGS}.querySelectorAll(':scope > [data-k]').length > 0 && ${GAP} <= 2`, 30_000);
  await app.until(`document.querySelector('.th .desk')?.dataset.desk === 'rest'`, 30_000).catch(() => {});
  await sleep(1_200);
}
const FACTS = `(() => {
  const s = ${MSGS}, b = document.querySelector('.th .desk-band');
  const dn = document.querySelector('.th .desk-dn')?.getBoundingClientRect();
  const m = document.querySelector('.map')?.getBoundingClientRect();
  return {
    gap: Math.round(${GAP}), pane: s.clientHeight, desk: document.querySelector('.th .desk')?.dataset.desk ?? null,
    band: !!b, over: !!b?.classList.contains('over'), pos: b ? getComputedStyle(b).position : null,
    bandH: b ? Math.round(b.getBoundingClientRect().height) : null, spb: getComputedStyle(s).scrollPaddingBottom,
    jump: !!dn, mini: !!m,
    covers: !!(dn && m && m.left < dn.right && m.right > dn.left && m.top < dn.bottom && m.bottom > dn.top),
    pointer: matchMedia('(pointer: coarse)').matches ? 'coarse' : 'fine',
  };
})()`;
let n = 0;
async function shot(state, f, theme) {
  const facts = await app.run(FACTS);
  const file = `${String(++n).padStart(2, "0")}-${state}-${f.name}-${f.width}x${f.height}${f.finger ? "-coarse" : ""}-${theme}.png`;
  const g = await app.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(OUT, file), Buffer.from(g.data, "base64"));
  manifest.shots.push({ file, state, viewport: `${f.width}x${f.height}`, theme, ...facts });
  console.log(`shot: ${file} ${J(facts)}`);
  return facts;
}
async function up(f) {
  const p = await app.run(`(() => { const r = ${MSGS}.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height * 0.3) }; })()`);
  for (let i = 0; i < 6; i++) {
    await app.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: p.x, y: p.y, deltaX: 0, deltaY: -Math.round(f.height * 0.8) });
    await sleep(60);
  }
  await app.until(`!!document.querySelector('.th .desk-dn')`, 5_000);
  // A reader reads a moment before going back: the wheel's own input long done.
  await sleep(1_500);
}

for (const [mode, theme] of MODES) {
  for (const f of FRAMES) {
    await frame(f, mode);
    const end = await shot("at-end", f, theme);
    if (end.over || end.spb !== "auto") manifest.notes.push(`${f.name}-${theme}: at the end, a band laid over or a scroll padding: ${J(end)}`);
    await up(f);
    const away = await shot("scrolled-away", f, theme);
    // On the desktop's wide pane the button is alone in the gutter, over none of the thread: no scroll padding.
    if (!away.over || away.pos !== "absolute" || away.spb !== (f.name === "desktop" ? "auto" : `${away.bandH}px`)) manifest.notes.push(`${f.name}-${theme}: scrolled away, the band not laid over as it should be: ${J(away)}`);
    if (away.pane !== end.pane) manifest.notes.push(`${f.name}-${theme}: the pane resized as the end was let go of: ${end.pane} -> ${away.pane}`);
    if (f.mini) {
      await app.run(`(__pill.split.detach(${J(other)}, null), __pill.split.collapse(false), __pill.split.corner('bottom-end'), true)`);
      await app.until(`!!document.querySelector('.map')`, 10_000);
      await sleep(900);
      const mini = await shot("scrolled-away-mini-pill", f, theme);
      if (mini.covers || !mini.jump) manifest.notes.push(`${f.name}-${theme}: the mini pill covers Jump to latest: ${J(mini)}`);
      await app.run(`(__pill.split.dismiss(), true)`);
    }
  }
}

writeFileSync(join(OUT, "manifest.json"), `${J(manifest, null, 1)}\n`);
if (STAMP) writeFileSync(join(OUT, "STAMP"), `${STAMP}\n`);
console.log(`shots: ${n} in ${OUT}; notes: ${J(manifest.notes)}`);
await app.close();
process.exit(manifest.notes.length ? 1 : 0);
