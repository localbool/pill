// Pictures for the Layer 3 visual audit of board waves/active #25863 (itm_01MA4KZXWNCYCGRT3D5NEMXMPN): a harness's
// "Update <harness> on <machine>" sheet (Settings, Models, a harness, Installation) for each thing a machine can say:
// Pill's own update brings it (Antigravity, its older node saying "Update Zeron to install this release"), words for a
// person (mise owns it) and a command to run (Homebrew owns Codex). At a computer's 1440x900 with a mouse, an iPad's
// 834x1194 and a phone's 390x844 with a finger, in Ink (dark) and Paper (light). Each picture's sheet is read for its
// words, its block, its buttons (44px under a finger, on screen) and sideways overflow: anything found is noted in
// notes.json and the script exits 1. Beside each PNG, a compact WebP of the same frame (`webp/`).
// `SHOTS_DEVICES=desktop,phone` takes only those.
// CHROME=… node test/harness-manual-update-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const out = resolve(process.argv[2] ?? "harness-manual-update-shots");
mkdirSync(join(out, "webp"), { recursive: true });
const J = JSON.stringify;
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const notes = [];
const screens = [];

const ONLY = (process.env.SHOTS_DEVICES ?? "").split(",").filter(Boolean);
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
].filter((d) => !ONLY.length || ONLY.includes(d.name));

/** As harnesses.test.mjs's: each harness's machines, and how each stands said here. */
const STUB = `(() => {
  const p = __pill.the();
  const mac = { node: 'n-mac', name: 'Studio Mac', online: true, installed: true, version: '1.2.0' };
  const box = { node: 'n-box', name: 'Build Box', online: true, installed: true, version: '1.2.0' };
  const machines = { antigravity: [mac, box], codex: [mac] };
  const says = {
    antigravity: [
      { node: 'n-mac', state: 'available', can_apply: false, installed_version: '1.2.0', latest_version: '1.3.0', manual_command: 'Update Zeron to install this release' },
      { node: 'n-box', state: 'available', can_apply: false, installed_version: '1.2.0', latest_version: '1.3.0', manual_command: 'Installed with mise: update it with \`mise upgrade\` (or change the version mise pins)' },
    ],
    codex: [{ node: 'n-mac', state: 'available', can_apply: false, installed_version: 'codex-cli 0.167.1', latest_version: '0.168.0', manual_command: 'brew upgrade codex' }],
  };
  const read = p.read.bind(p);
  p.read = (name, args, ...rest) => name !== 'harness.versions' ? read(name, args, ...rest) : read(name, args, ...rest).then((r) => {
    const hs = [...(r.harnesses ?? [])];
    for (const h of Object.keys(machines)) if (!hs.some((x) => String(x.harness).toLowerCase() === h)) hs.push({ harness: h });
    return { ...r, harnesses: hs.map((x) => (machines[String(x.harness).toLowerCase()] ? { ...x, nodes: machines[String(x.harness).toLowerCase()] } : x)) };
  });
  p.harnessUpdates = async (harness, action, node) => ({ harness, nodes: (says[harness] ?? []).filter((n) => !node || n.node === node) });
  return true;
})()`;

const SHEET = `[...document.querySelectorAll('.u-sheet')].find((s) => s.querySelector('.hx-manual'))`;
const READ = `(() => {
  const s = ${SHEET};
  if (!s) return null;
  const box = s.getBoundingClientRect();
  return {
    leads: [...s.querySelectorAll('.hx-manual > p')].map((p) => p.textContent.trim()),
    code: s.querySelector('.hx-manual .u-code')?.textContent.trim() ?? null,
    text: s.textContent,
    sheet: { l: box.left, r: box.right, t: box.top, b: box.bottom },
    foot: [...s.querySelectorAll('.u-sheet-f .u-btn')].map((b) => { const r = b.getBoundingClientRect(); return { words: b.textContent.trim(), quiet: b.classList.contains('quiet'), h: r.height, w: r.width, l: r.left, r: r.right, b: r.bottom, clipped: b.scrollWidth > b.clientWidth + 1 }; }),
    vw: innerWidth,
    vh: innerHeight,
    sideways: document.scrollingElement.scrollWidth > document.scrollingElement.clientWidth + 1,
  };
})()`;

const KINDS = [
  { kind: "needs-pill", harness: "antigravity", label: "Antigravity", node: "n-mac", feet: ["Check again", "Open Updates"], code: false },
  { kind: "prose", harness: "antigravity", label: "Antigravity", node: "n-box", feet: ["Check again"], code: false },
  { kind: "command", harness: "codex", label: "ChatGPT", node: "n-mac", feet: ["Check again"], code: true },
];

for (const d of DEVICES) {
  const app = await openApp({ width: d.width, height: d.height, hover: !d.finger });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 2, mobile: d.width <= 600 });
    if (d.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of ["ink", "paper"]) {
      for (const k of KINDS) {
        const file = `${d.name}-${mode === "ink" ? "dark" : "light"}-${k.kind}.png`;
        try {
          await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/` });
          await app.until(`typeof __pill !== 'undefined' && !!__pill.the && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
          if (d.finger) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }] });
          await app.run(STUB);
          await app.run(`(location.hash = ${J(`#/settings/models/${k.harness}`)}, true)`);
          const row = `document.querySelector('.us-page .hx-ver li[data-node=${k.node}] button.u-row')`;
          await app.until(`document.querySelector('.us-page #us-t')?.textContent.trim() === ${J(k.label)} && !!${row}`, 20_000);
          await app.run(`${row}.click()`);
          await app.until(`!!(${READ})?.leads.length`, 10_000);
          // Risen, not mid-rise: a phone's sheet comes up from below (`u-up`).
          await app.until(`(${SHEET})?.getAnimations({ subtree: true }).filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).every((a) => a.playState !== 'running') ?? false`, 10_000);
          await wait(300);
          await app.shot(join(out, file));
          const g = await app.send("Page.captureScreenshot", { format: "webp", quality: 55, clip: { x: 0, y: 0, width: d.width, height: d.height, scale: 0.5 } });
          writeFileSync(join(out, "webp", file.replace(/\.png$/, ".webp")), Buffer.from(g.data, "base64"));
          const s = await app.run(READ);
          const found = [];
          if (/Zeron/.test(s.text)) found.push("says Zeron");
          if (!!s.code !== k.code) found.push(`block: ${J(s.code)}`);
          if (k.kind !== "command" && /Run this on/.test(s.text)) found.push("Run this on without a command");
          if (J(s.foot.map((b) => b.words)) !== J(k.feet)) found.push(`buttons: ${J(s.foot.map((b) => b.words))}`);
          for (const b of s.foot) {
            if (b.l < -0.5 || b.r > s.vw + 0.5 || b.b > s.vh + 0.5) found.push(`${b.words} off screen ${J(b)}`);
            if (d.finger && b.h < 44) found.push(`${b.words} ${b.h}px under a finger`);
            if (b.clipped) found.push(`${b.words} clipped`);
          }
          if (s.sheet.l < -0.5 || s.sheet.r > s.vw + 0.5 || s.sheet.b > s.vh + 0.5) found.push(`sheet off screen ${J(s.sheet)}`);
          if (s.sideways) found.push("the page scrolls sideways");
          screens.push({ file, leads: s.leads, code: s.code, foot: s.foot, found });
          if (found.length) notes.push(`${file}: ${found.join("; ")}`);
        } catch (e) {
          notes.push(`${file}: ${String(e?.message ?? e).slice(0, 240)}`);
          await app.shot(join(out, file)).catch(() => {});
        }
      }
    }
  } finally {
    await app.close();
  }
}

writeFileSync(join(out, "notes.json"), JSON.stringify({ notes, screens }, null, 2));
console.log(JSON.stringify({ notes, screens }, null, 2));
process.exit(notes.length ? 1 : 0);
