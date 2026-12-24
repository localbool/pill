#!/usr/bin/env node
// The foot of a thread whose turn waits on its background group, with capsules on (owner, waves/active #59770: 44px of
// nothing between the last line and "Waiting on 1 in the background" on an iPad on its side): iPad 13" (its sidebar as
// wide as in that report) and 11" on their sides, iPad upright, a narrow and a wide desktop, and a phone, in Dark (ink)
// and Light (paper), on the real app against a real hub told `PILL_HUB_FEATURES=capsules`. Each is shot at the thread's
// end and scrolled up, and what stands between the last turn and the group's hairline is measured (`manifest.json`). A
// new thread's Desk is measured too.
//
// Run once on the base's build (`--dist`, `--label before`) and once on the change's (`--label after`).
//
//   CHROME=/path/to/chrome node test/desk-band-capsules-shots.mjs --out /tmp/shots --label after [--dist <dir>] [--only <frame>,<frame>]

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openAppWithRoom as openApp } from "./browser.mjs";
import { CAPSULES, FOOT_GAP, OWNER_SIDEBAR, onHub, setSidebar } from "./desk-band-foot.mjs";

const argv = process.argv.slice(2);
const arg = (flag, fallback) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : fallback);
const OUT = arg("--out", "/tmp/desk-band-capsules-shots");
const LABEL = arg("--label", "after");
const DIST = arg("--dist", "");
const ONLY = arg("--only", "").split(",").filter(Boolean);
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

const FRAMES = [
  { name: "ipad-13-landscape", width: 1376, height: 1032, finger: true, phone: false, sidebar: OWNER_SIDEBAR },
  { name: "ipad-11-landscape", width: 1194, height: 834, finger: true, phone: false },
  { name: "ipad-portrait", width: 834, height: 1194, finger: true, phone: false },
  { name: "desktop-narrow", width: 1000, height: 800, finger: false, phone: false },
  { name: "desktop-wide", width: 1440, height: 900, finger: false, phone: false },
  { name: "phone", width: 390, height: 844, finger: true, phone: true },
].filter((f) => !ONLY.length || ONLY.includes(f.name));
const MODES = [
  ["ink", "dark"],
  ["paper", "light"],
];
const MSGS = `document.querySelector('.th .msgs')`;
const settle = `new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`;
const manifest = { label: LABEL, shots: [], fresh: [] };

for (const f of FRAMES) {
  const app = await onHub(CAPSULES, () => openApp({ width: f.width, height: f.height, ...(DIST ? { dist: resolve(DIST) } : {}) }));
  try {
    await app.until(`document.documentElement.hasAttribute('data-capsule')`, 30_000);
    if (f.finger) {
      await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 0, mobile: f.phone, screenWidth: f.width, screenHeight: f.height });
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await app.until(`screen.width === ${f.width} && matchMedia('(pointer: coarse)').matches`, 5_000);
    }
    if (f.sidebar) await setSidebar(app, f.sidebar);
    const made = await app.run(`__pill.the().send("thread.create", { project: null, title: "Ship the gateway fix", harness: "claude-code" }).answer`);
    if (!made.ok) throw new Error(J(made));
    const id = made.output.row.id;
    await app.until(`!!__pill.the().row('thread', ${J(id)})`);
    await app.run(`(__pill.go({ project: null, screen: { kind: "thread", id: ${J(id)} } }), true)`);
    await app.until(`!!document.querySelector('#th-title') && !!document.querySelector('.th > .desk')`, 15_000);
    await sleep(800);
    const fresh = await app.run(FOOT_GAP);
    manifest.fresh.push({ frame: f.name, ...fresh });
    console.log(`new thread: ${LABEL} ${f.name} ${J(fresh)}`);

    const send = async (text) => {
      const sent = await app.run(`__pill.the().send("thread.send", { thread: ${J(id)}, text: ${J(text)} }).answer`);
      if (!sent.ok) throw new Error(J(sent));
    };
    const over = `(() => { const r = __pill.the().row('thread', ${J(id)}); return !!r && !r.turn && r.state !== 'running'; })()`;
    await send("show me a long run of work 210 tall");
    await app.until(`(__pill.the().thread(${J(id)})?.pieces ?? []).some((p) => p.entry?.kind === 'compaction') && ${over}`, 60_000);
    await app.until(`document.querySelector('.th .desk')?.dataset.desk === 'rest'`, 20_000);
    await send("show me live work");
    await app.until(`(() => { const g = ${FOOT_GAP}; return g.state === 'tool' && g.waiting && g.line === 'Waiting on 1 in the background' && g.gap <= 1; })()`, 30_000);
    await sleep(600);

    const shoot = async (state) => {
      for (const [mode, theme] of MODES) {
        await app.run(`(() => { document.documentElement.dataset.mode = ${J(mode)}; document.querySelectorAll('.scr').forEach((s) => (s.dataset.mode = ${J(mode)})); return true; })()`);
        await app.run(settle);
        await sleep(300);
        const g = await app.run(FOOT_GAP);
        const file = `${LABEL}-${state}-${f.name}-${f.width}x${f.height}-${theme}.png`;
        await app.shot(join(OUT, file));
        manifest.shots.push({ file, state, frame: f.name, viewport: `${f.width}x${f.height}`, theme, ...g });
        console.log(`shot: ${file} ${J(g)}`);
        if (f.sidebar && g.wide) throw new Error(`${file}: a wide pane, not the narrow one of the report`);
        if (!g.waiting) throw new Error(`${file}: the turn ended before it was shot`);
      }
    };
    await shoot("at-end");
    const at = await app.run(`(() => { const r = ${MSGS}.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 3) }; })()`);
    for (let i = 0; i < 8 && !(await app.run(`!!document.querySelector('.th .desk-dn')`)); i++) {
      await app.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: at.x, y: at.y, deltaX: 0, deltaY: -240 });
      await sleep(150);
    }
    await app.until(`!!document.querySelector('.th .desk-dn')`, 5_000);
    await sleep(300);
    await shoot("scrolled-up");
  } finally {
    await app.close();
  }
}
writeFileSync(join(OUT, `manifest-${LABEL}.json`), `${J(manifest, null, 1)}\n`);
console.log(`shots: ${manifest.shots.length} in ${OUT}`);
