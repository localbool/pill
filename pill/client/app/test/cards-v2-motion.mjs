// The second design moving, on the running app, as a phone shows it: a range chosen, a finger along the line. Frames as Chrome painted them, with their own times, for ffmpeg to join (`frames.txt`). The pale ring is the
// finger, drawn by this script alone.
//   CHROME=... node test/cards-v2-motion.mjs <folder> [ink|paper]
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { V2, cardsV2, id } from "./cards-v2-fixture.mjs";
const out = resolve(process.argv[2] ?? "cards-v2-motion");
const mode = process.argv[3] ?? "ink";
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const app = await openApp({ width: 390, height: 844, hover: false });
try {
  await app.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/` });
  await app.until(`typeof __pill !== 'undefined' && !!__pill.inApp && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "prefers-reduced-motion", value: "no-preference" }, { name: "prefers-color-scheme", value: mode === "ink" ? "dark" : "light" }] });
  const all = cardsV2();
  await app.run(`__pill.inApp.cards(${J({ cards: all, features: V2 })})`);
  const at = (m) => Date.now() - m * 60_000;
  const say = (text, k, m) => ({ message_id: `q${k}`, side: "out", text, at: at(m), read_at: at(m - 0.2) });
  const card = (n, m) => ({ message_id: `c${n}`, side: "in", text: "", at: at(m), card: { id: id(n), title: all[n - 1].card.title, view: all[n - 1].card } });
  await app.run(`__pill.inApp.standIn(${J({ feed: { rev: 9, thread: "thr_stand_in", typing: false, reactions: {}, messages: [say("How's ENBD doing?", 1, 30), card(1, 29), say("Ask the team about lunch", 2, 20), card(9, 19), say("What's left to buy?", 3, 12), card(7, 11)] } })})`);
  await app.run(`__pill.go(${J({ project: null, screen: { kind: "in-app" } })})`);
  await app.until(`document.querySelectorAll('.iac .iac-card.v2').length === 3 && !document.querySelector('.iac-card.wait')`, 20_000);
  await app.run(`(() => { const e = document.createElement('div'); e.id = 'finger'; e.style.cssText = 'position:fixed;z-index:99999;left:0;top:0;width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;background:rgb(255 255 255/.28);box-shadow:0 0 0 1.5px rgb(255 255 255/.6);opacity:0;pointer-events:none;transition:opacity .15s'; document.body.append(e); return true; })()`);
  const finger = (x, y, on) => app.run(`(() => { const e = document.getElementById('finger'); e.style.transform = 'translate(${x}px,${y}px)'; e.style.opacity = '${on ? 1 : 0}'; return true; })()`);
  const rect = (sel) => app.run(`(() => { const r = document.querySelector(${J(sel)}).getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
  const top = async (n, ms = 700) => {
    await app.run(`(() => { const l = document.querySelector('.iac-log'); const c = document.querySelector('[data-card="${id(n)}"]'); const from = l.scrollTop; const to = from + c.getBoundingClientRect().top - l.getBoundingClientRect().top - 60; const t0 = performance.now(); const f = (t) => { const k = Math.min(1, (t - t0) / ${ms}); l.scrollTop = from + (to - from) * (1 - Math.pow(1 - k, 4)); if (k < 1) requestAnimationFrame(f); }; requestAnimationFrame(f); return true; })()`);
    await wait(ms + 150);
  };
  const tap = async (sel) => {
    const r = await rect(sel);
    const [x, y] = [r.x + r.w / 2, r.y + r.h / 2];
    await finger(x, y, true);
    await wait(180);
    await app.run(`document.querySelector(${J(sel)}).click()`);
    await wait(120);
    await finger(x, y, false);
  };
  await top(1, 10);
  await wait(700);
  const frames = [];
  let going = true;
  const film = (async () => {
    while (going) {
      const t = performance.now();
      const g = await app.send("Page.captureScreenshot", { format: "jpeg", quality: 90, optimizeForSpeed: true });
      frames.push({ t, data: g.data });
    }
  })();
  await wait(700);
  const tab = (k) => `[data-card="${id(1)}"] .c2-tabs button:nth-of-type(${k})`;
  await tap(tab(4));
  await wait(1000);
  await tap(tab(1));
  await wait(1000);
  await tap(tab(3));
  await wait(900);
  const p = await rect(`[data-card="${id(1)}"] .c2-plot-b`);
  const y = p.y + p.h * 0.6;
  const x = (f) => p.x + p.w * f;
  await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x(0.9), y }] });
  for (let i = 0; i <= 60; i++) {
    const f = 0.9 - 0.62 * (0.5 - 0.5 * Math.cos((i / 60) * Math.PI * 1.6));
    await finger(x(f), y, true);
    await app.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x(f), y }] });
    await wait(24);
  }
  await wait(300);
  await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await finger(0, 0, false);
  await wait(800);
  going = false;
  await film;
  const list = [];
  frames.forEach((f, i) => {
    const name = `f${String(i).padStart(4, "0")}.jpg`;
    writeFileSync(join(out, name), Buffer.from(f.data, "base64"));
    list.push(`file '${name}'`, `duration ${(((frames[i + 1]?.t ?? f.t + 60) - f.t) / 1000).toFixed(4)}`);
  });
  writeFileSync(join(out, "frames.txt"), `${list.join("\n")}\n`);
  console.log(J({ frames: frames.length, seconds: (frames.at(-1).t - frames[0].t) / 1000 }));
} finally {
  await app.close();
}
