#!/usr/bin/env node
// A long thread scrolled up, as a contact sheet (UI Quality Gate, layer 3; wave #26903, thread scroll on a fling):
// Desktop (1440x900, mouse), Tablet (834x1194, finger) and Phone (390x844, finger), in Dark (ink) and Light (paper).
// Each frame opens the seeded long thread at its end, flings it up (Chrome's own synthetic scroll gesture, a finger's
// fling coasting on where the frame has one) to about the middle and shoots it, then flings on to the very top and
// shoots that: the first turn (or Show earlier) at the top, no spacer and no blank above it. With each shot, what the
// list drew there: the scroll, the top spacer's height, the turns drawn, and the scroll writes the app made mid-fling.
//
// Each shot is kept as a PNG at 1x, and as a small WebP (the pane, scaled to at most 700 wide): `--pack` prints the
// WebPs and the manifest as one base64 tar between BEGIN and END lines, so the sheet comes back in a job's output.
//
//   CHROME=/path/to/chrome node test/thread-fling-shots.mjs --out /tmp/fling-shots [--stamp "<branch> <sha>"] [--pack]

import { execFileSync } from "node:child_process";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(HERE, "../../../target/release/pill-hub");
const argv = process.argv.slice(2);
const arg = (flag, fallback) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : fallback);
const OUT = arg("--out", "/tmp/fling-shots");
const STAMP = arg("--stamp", "");
const PACK = argv.includes("--pack");
/** Another build of the app to serve (`openApp`'s `dist`), such as one not minified, whose writes' stacks read. */
const DIST = arg("--dist", "");
/** Only these frames (`desktop`, `tablet`, `phone`), comma separated. */
const ONLY = arg("--only", "");
/** The most base64 a job's output keeps of the sheet, with room for the rest of what the job says. */
const BUDGET = 440_000;
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);

const FRAMES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
].filter((f) => !ONLY || ONLY.split(",").includes(f.name));
const MODES = [
  ["ink", "dark"],
  ["paper", "light"],
];
const MSGS = `document.querySelector('.th .msgs')`;

const app = await openApp({ long: 1, entries: 600, width: 1440, height: 900, hover: true, scale: 1, ...(DIST ? { dist: resolve(DIST) } : {}) });
const id = app.world.long[0];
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
  await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 0, mobile: f.finger });
  if (f.finger) {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    touched = true;
  }
  await app.send("Page.navigate", { url: `${base}${mode === "paper" ? "?mode=paper" : ""}` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await app.run(`(__pill.go({ project: __pill.the().row('thread', ${J(id)})?.project ?? null, screen: { kind: "thread", id: ${J(id)} } }), true)`);
  await app.until(`${MSGS} && ${MSGS}.querySelectorAll(':scope > [data-k]').length > 0 && ${MSGS}.scrollHeight - ${MSGS}.clientHeight - ${MSGS}.scrollTop <= 2`, 30_000);
  await sleep(1_200);
  // Every write the app makes to the scroll, and every scroll that is not one (a fling's), timed.
  await app.run(`(() => {
    const s = ${MSGS}, d = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
    const t = (window.__f = { log: [], moves: [] });
    Object.defineProperty(s, 'scrollTop', { configurable: true, get() { return d.get.call(this); }, set(v) {
      const vsp = !!(this.firstElementChild && this.firstElementChild.classList.contains('vsp'));
      const from = d.get.call(this);
      d.set.call(this, v);
      const to = d.get.call(this);
      // At the end (following it): the thread held at its end, no move of the screen among the turns.
      const end = Math.abs(to - (this.scrollHeight - this.clientHeight)) < 2;
      t.log.push({ at: performance.now(), vsp, end, by: Math.round(to - from), stack: (new Error().stack || '').split('\\n').slice(2, 8).map((l) => l.trim().replace(/\\(?https?:[^)]*\\/assets\\//, '(').slice(0, 60)).join(' < ') });
    } });
    let seen = t.log.length;
    s.addEventListener('scroll', () => { if (t.log.length === seen) t.moves.push(performance.now()); seen = t.log.length; });
    return true;
  })()`);
}
const at = () => app.run(`(() => { const r = ${MSGS}.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height * 0.3) }; })()`);
// A fling up: a scroll a frame (16ms apart), fast at first and slowing as a fling's momentum does, `dy` in all.
// Chrome's own synthetic gesture moves nothing on a headless page with touch emulated, so the wheel stands in for the
// finger: the list hears a scroll either way (thread/virtual.ts reads only where the scroll went).
async function fling(f, dy) {
  const p = await at();
  let left = dy;
  for (let v = dy / 12; left > 0; v = Math.max(8, v * 0.9)) {
    const step = Math.min(left, Math.round(v));
    await app.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: p.x, y: p.y, deltaX: 0, deltaY: -step });
    left -= step;
    await sleep(16);
  }
}
const still = () =>
  app.run(`new Promise((done) => { const s = ${MSGS}; let last = -1, same = 0, n = 0; (function look() { const now = s.scrollTop; same = now === last ? same + 1 : 0; last = now; if (same >= 6 || ++n > 300) return done(true); requestAnimationFrame(look); })(); })`);
const FACTS = `(() => {
  const s = ${MSGS}, c = s.firstElementChild, t = window.__f;
  const pad = parseFloat(getComputedStyle(s).paddingTop) || 0;
  const near = t.log.filter((w) => !w.end && t.moves.some((m) => m <= w.at + 1 && w.at - m < 120));
  const mid = near.filter((w) => w.vsp);
  const midFling = mid.length;
  // Mid-fling with no spacer drawn as well: the first turn drawn, what the spacer still held given back as it came.
  const midFlingAll = near.length;
  const atEnd = t.log.filter((w) => w.end).length;
  const samples = mid.slice(0, 6).map((w) => w.by + ' ' + w.stack);
  return {
    top: Math.round(s.scrollTop), height: s.scrollHeight, turns: s.querySelectorAll(':scope > [data-k]').length,
    spacer: c && c.classList.contains('vsp') ? Math.round(c.getBoundingClientRect().height) : 0,
    first: c ? c.className : null, gap: c ? Math.round(c.getBoundingClientRect().top - s.getBoundingClientRect().top - pad) : null,
    writes: t.log.length, midFling, midFlingAll, atEnd, samples, pointer: matchMedia('(pointer: coarse)').matches ? 'coarse' : 'fine',
  };
})()`;
let n = 0;
async function shot(state, f, theme) {
  await still();
  await sleep(450);
  await still();
  const facts = await app.run(FACTS);
  const file = `${String(++n).padStart(2, "0")}-${state}-${f.name}-${theme}.png`;
  const g = await app.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(OUT, file), Buffer.from(g.data, "base64"));
  const w = await app.run(`innerWidth`);
  const h = await app.run(`innerHeight`);
  const small = await app.send("Page.captureScreenshot", { format: "webp", quality: 40, clip: { x: 0, y: 0, width: w, height: h, scale: Math.min(1, 700 / w) } });
  writeFileSync(join(OUT, file.replace(/\.png$/, ".webp")), Buffer.from(small.data, "base64"));
  manifest.shots.push({ file, state, viewport: `${f.width}x${f.height}`, theme, ...facts });
  console.log(`shot: ${file} ${J(facts)}`);
  return facts;
}

for (const [mode, theme] of MODES) {
  for (const f of FRAMES) {
    await frame(f, mode);
    const total = await app.run(`${MSGS}.scrollHeight`);
    // Up to about the middle of what is drawn as the thread's height, a fling at a time.
    for (let i = 0; i < 40; i++) {
      const top = await app.run(`${MSGS}.scrollTop`);
      if (top <= total * 0.5) break;
      await fling(f, Math.round(f.height * 1.6));
      await sleep(100);
    }
    const mid = await shot("mid-thread", f, theme);
    if (mid.midFling) manifest.notes.push(`${f.name}-${theme}: ${mid.midFling} scroll writes mid-fling with turns above`);
    // On to the very top.
    for (let i = 0; i < 120; i++) {
      const s = await app.run(`({ top: ${MSGS}.scrollTop, spacer: !!(${MSGS}.firstElementChild && ${MSGS}.firstElementChild.classList.contains('vsp')) })`);
      if (s.top <= 0 && !s.spacer) break;
      await fling(f, Math.round(f.height * 2));
      await sleep(100);
    }
    const top = await shot("turn-0", f, theme);
    if (top.top !== 0 || /\bvsp\b/.test(top.first ?? "") || Math.abs(top.gap ?? 99) > 1) manifest.notes.push(`${f.name}-${theme}: not cleanly at the top: ${J(top)}`);
    // On to the top, the window's older pieces are read in ahead of its first turn (autoMore.ts), taken up by the room
    // the spacer makes for them (virtual.ts `reserve`): writes with the spacer drawn there are the window's, told apart
    // from a fling's mid-thread; `all` counts those with no spacer drawn too (the first turn come, or a page read in late).
    manifest.boundary = { ...(manifest.boundary ?? {}), [`${f.name}-${theme}`]: top.midFling - mid.midFling };
    manifest.boundaryAll = { ...(manifest.boundaryAll ?? {}), [`${f.name}-${theme}`]: top.midFlingAll - mid.midFlingAll };
  }
}

writeFileSync(join(OUT, "manifest.json"), `${J(manifest, null, 1)}\n`);
if (STAMP) writeFileSync(join(OUT, "STAMP"), `${STAMP}\n`);
console.log(`shots: ${n} in ${OUT}; notes: ${J(manifest.notes)}; window-boundary writes on the way to the top: ${J(manifest.boundary ?? {})}; all mid-fling writes on the way: ${J(manifest.boundaryAll ?? {})}`);
if (PACK) {
  let names = manifest.shots.map((s) => s.file.replace(/\.png$/, ".webp"));
  const size = (list) => list.reduce((a, f) => a + statSync(join(OUT, f)).size, 0);
  while (names.length && size(names) * 1.37 >= BUDGET) names = names.slice(0, -1);
  const tar = execFileSync("tar", ["-C", OUT, "-cf", "-", "manifest.json", ...names], { maxBuffer: 64 << 20 });
  console.log(`PACK files=${names.length}/${manifest.shots.length} bytes=${tar.length}`);
  console.log("BEGIN-FLING-SHOTS");
  const b64 = tar.toString("base64");
  for (let i = 0; i < b64.length; i += 4096) console.log(b64.slice(i, i + 4096));
  console.log("END-FLING-SHOTS");
}
await app.close?.();
process.exit(manifest.notes.length ? 1 : 0);
