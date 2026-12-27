#!/usr/bin/env node
// A phone's screen as a message is sent from higher up in a long thread with the keyboard open, and Jump to latest is
// pressed after: what stills cannot show of the glide (thread/follow.ts). The running app (a real hub, the built client)
// in Playwright's WebKit at 390x844, a finger's page: no iPhone, and the keyboard is a stand-in drawn at the foot, said so
// on it.
//
// WebKit here draws on the CPU and drops frames a phone would not, so it is not filmed as it runs: the page's clock is
// held, moved on 1/60 s at a time (its timers, its animation frames and its CSS animations with it), and each frame is
// kept once drawn. The pictures played at 60 a second are the app's own motion at its own speed. What the hub says after
// the Send is let in on that clock too, a message every few frames.
//
//   PLAYWRIGHT_DIR=/tmp/pw-webkit node test/send-glide-video.mjs --out /tmp/send-glide-video
//
// Writes frames/NNNNN.jpg and times.json (the frame each thing happened at; where the message and the end stood in each
// frame of the two glides).

import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { JUMP, MSGS, STATE, longThread, openAt, sleep } from "./send-glide-fixture.mjs";

const J = JSON.stringify;
const argv = process.argv.slice(2);
const OUT = resolve(argv.includes("--out") ? argv[argv.indexOf("--out") + 1] : "/tmp/send-glide-video");
mkdirSync(join(OUT, "frames"), { recursive: true });
const { webkit } = createRequire(join(resolve(process.env.PLAYWRIGHT_DIR), "package.json"))("playwright");
const ASK = "show me the times";
const KEYS_PX = 300;

/** The stand-in keyboard, up or away: the thread's pane ends on it, as it does on a phone's (shell/viewport.ts). */
const KEYS = (up) => `(() => {
  let k = document.getElementById('sim-keys');
  if (!k) { k = document.createElement('div'); k.id = 'sim-keys'; k.textContent = 'Simulated keyboard'; k.style.cssText = 'position:fixed;inset-inline:0;bottom:0;height:${KEYS_PX}px;display:grid;place-items:center;background:#2c2c2e;color:#aeaeb2;font:500 14px system-ui;z-index:9999;transition:translate 250ms cubic-bezier(.38,.7,.125,1);translate:0 100%;pointer-events:none'; document.body.append(k); k.getBoundingClientRect(); }
  const th = document.querySelector('.th').style;
  th.boxSizing = 'border-box';
  th.paddingBottom = ${up ? `'${KEYS_PX}px'` : "''"};
  k.style.translate = ${up ? "'0 0'" : "'0 100%'"};
  return true;
})()`;
/** A finger's drag up through the thread, `px` over 900 ms, on the page's clock. */
const READ_UP = (px) => `(() => { const s = ${MSGS}; s.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true })); const from = s.scrollTop, t0 = performance.now(); (function up() { const k = Math.min(1, (performance.now() - t0) / 900); s.scrollTop = from - ${px} * (1 - (1 - k) ** 3); if (k < 1) requestAnimationFrame(up); })(); return true; })()`;
/** The page's CSS animations and transitions, held and moved on with its clock. */
const ANIMATE = (ms) => `(() => { for (const a of document.getAnimations()) { if (a.playState === 'running') a.pause(); if (a.playState !== 'paused') continue; const end = a.effect?.getComputedTiming().endTime ?? 0; const at = Number(a.currentTime ?? 0) + ${ms}; if (at >= end && Number.isFinite(end)) a.finish(); else a.currentTime = at; } return true; })()`;
/** What the hub says, kept, and let in a message at a time. */
const KEEP = `(() => { const p = __pill.the(), take = Object.getPrototypeOf(p).receive; window.__kept = []; p.receive = (m) => void window.__kept.push(m); window.__one = () => (window.__kept.length ? (take.call(p, window.__kept.shift()), true) : false); window.__free = () => { delete p.receive; while (window.__kept.length) take.call(p, window.__kept.shift()); return true; }; return true; })()`;

const app = await openApp({ width: 1440, height: 900, room: 40 });
const browser = await webkit.launch();
try {
  const id = await longThread(app, "Release night");
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, colorScheme: "dark" });
  const p = await ctx.newPage();
  const page = {
    run: (e) => p.evaluate(e),
    until: async (e, ms = 10_000) => {
      for (const end = Date.now() + ms; ; await sleep(50)) {
        const v = await p.evaluate(e).catch(() => null);
        if (v) return v;
        if (Date.now() > end) throw new Error(`not in time: ${e.slice(0, 200)}`);
      }
    },
  };
  await p.clock.install({ time: new Date() });
  await p.addInitScript(() => void (globalThis.__PILL_TEST__ = true));
  await p.goto(`http://127.0.0.1:${app.port}/?mode=ink`);
  await page.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col, .app') && !!__pill.the().status?.member`, 60_000);
  await openAt(page, id);

  // From here the page's clock is this one's.
  await p.clock.pauseAt((await page.run("Date.now()")) + 200);
  let n = 0;
  let letIn = false;
  const marks = {};
  const paths = {};
  /** `count` frames, each 1/60 s on; `path`: where `mark` stood in each kept under that name. */
  const roll = async (count, { path, mark = ASK } = {}) => {
    for (let i = 0; i < count; i++) {
      const ms = n % 3 === 2 ? 16 : 17;
      if (letIn && n % 3 === 0) await page.run(`window.__one()`);
      await p.clock.runFor(ms);
      await page.run(ANIMATE(ms));
      await p.screenshot({ path: join(OUT, "frames", `${String(n).padStart(5, "0")}.jpg`), type: "jpeg", quality: 92, caret: "initial", animations: "allow" });
      n++;
      if (!path) continue;
      const s = await page.run(STATE(mark));
      (paths[path] ??= []).push({ me: s.me, gap: s.gap, anchor: s.anchor, blank: s.blank });
    }
  };
  const tap = async (sel) => {
    const at = await page.run(`(() => { const r = document.querySelector(${J(sel)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await p.touchscreen.tap(at.x, at.y);
  };

  await roll(30);
  marks.readUp = n;
  await page.run(READ_UP(1500));
  await roll(90);
  marks.keyboard = n;
  await page.run(KEYS(true));
  await page.run(`(() => { const m = document.querySelector('.th #msg'); m.focus(); m.__api.focus(); return true; })()`);
  await roll(30);
  for (const c of ASK) {
    await p.keyboard.insertText(c);
    await roll(4);
  }
  await roll(30);
  await page.run(KEEP);
  letIn = true;
  // The keyboard goes about 200 ms after Send, as an iPhone's does.
  await page.run(`(document.querySelector('.th .sendc .snd').addEventListener('click', () => setTimeout(() => ${KEYS(false)}, 200), { once: true }), true)`);
  marks.send = n;
  await tap(".th .sendc .snd");
  await roll(60, { path: "send" });
  // The reply, to its end (at most 5 s of it).
  const over = `!window.__kept.length && !['running', 'queued'].includes(__pill.the().row('thread', ${J(id)})?.state) && !${STATE(ASK)}.kind`;
  for (let i = 0; i < 300 && !(i > 30 && (await page.run(over))); i++) await roll(1);
  marks.replied = n;
  letIn = false;
  await page.run(`window.__free()`);
  await roll(30);
  marks.readUpAgain = n;
  await page.run(READ_UP(1500));
  await roll(100);
  marks.jump = n;
  await tap(JUMP);
  await roll(40, { path: "jump", mark: "Rack" });
  await roll(60);
  marks.end = n;
  const way = paths.send.filter((f) => f.anchor === "gliding");
  const jump = paths.jump.map((f) => f.gap);
  const out = {
    webkit: browser.version(),
    frames: n,
    marks,
    send: { frames: way.length, path: way.map((f) => f.me), rest: paths.send.at(-1), onlyUp: way.every((f, i) => !i || f.me <= way[i - 1].me), blank: Math.max(...paths.send.map((f) => f.blank)) },
    jump: { frames: jump.findIndex((g) => g <= 1) + 1, path: jump.slice(0, 24), blank: Math.max(...paths.jump.map((f) => f.blank)) },
  };
  writeFileSync(join(OUT, "times.json"), J(out, null, 2));
  console.log(J(out));
} finally {
  await browser.close();
  await app.close();
}
