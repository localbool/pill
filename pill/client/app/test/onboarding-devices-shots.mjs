// Pictures of the setup guide's Devices and Agent steps for looking at by eye, at the desktop's (1440, a mouse), an
// iPad's (834x1112 and 834x1194, a finger) and a phone's (390, a finger) widths, in Ink and Paper, with what each says
// of its own spacing: the phone mockup against the window's greeting (Devices), and the prompt's text against its
// scrollbar (Agent). Not a test.
// CHROME=… node test/onboarding-devices-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const out = resolve(process.argv[2] ?? "shots");
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Devices: the phone (its 6px outline with it) against every message in the window beside it, overlap in px.
const PHONE = `(() => {
  const p = document.querySelector('.onb .onb-wrap > .onb-phone');
  if (!p) return { phone: false };
  const r = p.getBoundingClientRect();
  const o = { l: r.left - 6, t: r.top - 6, r: r.right + 6, b: r.bottom + 6 };
  const msgs = [...document.querySelectorAll('.onb .onb-wrap > .onb-mini .onb-msg')].map((m) => {
    const a = m.getBoundingClientRect();
    const w = Math.max(0, Math.min(a.right, o.r) - Math.max(a.left, o.l));
    const h = Math.max(0, Math.min(a.bottom, o.b) - Math.max(a.top, o.t));
    return { text: m.textContent.trim().slice(0, 40), overlap: Math.round(w * h), gapAbove: Math.round(o.t - a.bottom) };
  });
  // Its scan frame, title and caption against its inner box (inside its 8px bezel): px past each edge, 0 when inside.
  const cs = getComputedStyle(p);
  const pad = { l: parseFloat(cs.paddingLeft), t: parseFloat(cs.paddingTop), r: parseFloat(cs.paddingRight), b: parseFloat(cs.paddingBottom) };
  const inner = { l: r.left + pad.l, t: r.top + pad.t, r: r.right - pad.r, b: r.bottom - pad.b };
  const past = (sel) => {
    const e = p.querySelector(sel);
    if (!e) return null;
    const a = e.getBoundingClientRect();
    return Math.round(Math.max(0, inner.l - a.left, a.right - inner.r, inner.t - a.top, a.bottom - inner.b));
  };
  const inside = { finder: past('.onb-pstate .onb-finder'), title: past('.onb-pstate b'), caption: past('.onb-pstate p'), scroll: p.scrollWidth > p.clientWidth || p.scrollHeight > p.clientHeight };
  return { phone: true, size: [Math.round(r.width), Math.round(r.height)], msgs, inside, caption: document.querySelector('.onb .onb-phone .onb-pstate:has(.onb-finder) p')?.textContent.trim() ?? null };
})()`;
// Agent: the prompt's widest line against its content edge (the scrollbar's side), in px.
const PROMPT = `(() => {
  const pre = document.querySelector('.onb .onb-prompt pre');
  if (!pre) return null;
  const range = document.createRange();
  range.selectNodeContents(pre);
  const right = Math.max(...[...range.getClientRects()].map((x) => x.right));
  const box = pre.getBoundingClientRect();
  const bar = pre.offsetWidth - pre.clientWidth;
  return { scrollbar: bar, textToScrollbar: Math.round(box.right - bar - right), wide: pre.scrollWidth > pre.clientWidth, page: document.documentElement.scrollWidth > innerWidth };
})()`;

// A small JPEG of one part alone (the side, the prompt), for a quick look where the full shots cannot be fetched.
async function small(app, path, sel) {
  const r = await app.run(`(() => { const b = document.querySelector(${JSON.stringify(sel)})?.getBoundingClientRect(); return b && { x: b.x, y: b.y, width: b.width, height: b.height }; })()`);
  if (!r) return;
  const g = await app.send("Page.captureScreenshot", { format: "jpeg", quality: 55, clip: { ...r, scale: 0.35 } });
  writeFileSync(path, Buffer.from(g.data, "base64"));
}

const geo = {};
// The desktop's, two short desktop windows (the phone at its least height), an iPad's two and a phone's.
for (const [w, h, finger] of [[1440, 900, false], [1366, 657, false], [1280, 720, false], [834, 1112, true], [834, 1194, true], [390, 844, true]]) {
  const app = await openApp({ width: w, height: h, hover: !finger });
  try {
    if (finger) {
      await app.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 2, mobile: true });
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await wait(200);
    }
    for (const step of ["devices", "agent"]) {
      await app.run(`window.__pill.onboarding.open(${JSON.stringify(step)})`);
      await app.until(`document.querySelector('.onb .onb-stage')?.dataset.step === ${JSON.stringify(step)}`, 10_000);
      await wait(900);
      for (const mode of ["ink", "paper"]) {
        await app.run(`(() => { document.documentElement.dataset.mode = ${JSON.stringify(mode)}; const s = document.querySelector('.scr.app'); if (s) s.dataset.mode = ${JSON.stringify(mode)}; })()`);
        await wait(350);
        const name = `onb-${step}-${w}x${h}-${mode}`;
        // The side (the window and the phone) brought into view, then the whole pane from the top.
        if (step === "devices") {
          await app.run(`document.querySelector('.onb .onb-side')?.scrollIntoView({ block: 'end' })`);
          await wait(200);
          await app.shot(join(out, `${name}-side.png`));
          await small(app, join(out, `${name}-side.small.jpg`), ".onb .onb-side");
        } else {
          await app.run(`document.querySelector('.onb .onb-prompt')?.scrollIntoView({ block: 'center' })`);
          await wait(200);
          await app.shot(join(out, `${name}-prompt.png`));
          await small(app, join(out, `${name}-prompt.small.jpg`), ".onb .onb-prompt");
        }
        await app.run(`(() => { document.querySelector('.onb .onb-stage')?.scrollIntoView({ block: 'start' }); document.querySelector('.onb')?.scrollTo?.(0, 0); })()`);
        await wait(200);
        await app.shot(join(out, `${name}.png`));
        geo[name] = await app.run(step === "devices" ? PHONE : PROMPT);
      }
    }
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, "onb-geo.json"), JSON.stringify(geo, null, 1));
console.log(JSON.stringify(geo, null, 1));
// What must hold: the phone on no message, and everything in it inside its bezel.
const bad = Object.entries(geo).filter(([k, v]) => k.startsWith("onb-devices-") && (!v?.phone || v.msgs.some((m) => m.overlap > 0) || v.inside.scroll || ["finder", "title", "caption"].some((x) => v.inside[x] !== 0)));
for (const [k, v] of bad) console.error(`not clear: ${k} ${JSON.stringify(v)}`);
if (bad.length) process.exitCode = 1;
