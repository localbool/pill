// Wave N9e, filmed in the real app (a demo hub, Chrome) for the owner to look at: each moment as a member has it, on a
// desktop, an iPad and a phone. The machine that films has no graphics chip, so the page's clock runs at a tenth while it
// is filmed (its animations by the browser's own rate, its timers and `performance.now` by a script), and the frames are
// put back on the true clock after: 60 a second, each drawn whole. Nothing in the app is changed for it.
//
//   CHROME=… node test/n9e-polish-films.mjs <folder> [film…]
//
// The app must be a review build (`VITE_PILL_REVIEW=on npm run build`): its samples are pressed through `?film`.

import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(process.argv[2] ?? "shots/n9e-films");
const only = process.argv.slice(3);
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** How much slower than life the page runs while a film is taken. */
const SLOW = 10;

/** The page's own clock, slowed on demand: `__slow(n)`. */
const CLOCK = `(() => {
  globalThis.__PILL_MOTION__ = true;
  const now = performance.now.bind(performance), timeout = window.setTimeout.bind(window);
  let rate = 1, base = now(), at = base;
  const read = () => at + (now() - base) / rate;
  performance.now = read;
  window.setTimeout = (f, ms, ...a) => timeout(f, (Number(ms) || 0) * rate, ...a);
  // When a finger moved, on the same clock: a flick is read by its speed.
  const stamp = Object.getOwnPropertyDescriptor(Event.prototype, 'timeStamp').get;
  Object.defineProperty(Event.prototype, 'timeStamp', { configurable: true, get() { return at + (stamp.call(this) - base) / rate; } });
  window.__slow = (n) => { at = read(); base = now(); rate = n; };
  // Where a finger or the mouse is: seen in the film alone.
  window.__dot = (x, y, down, kind) => {
    let d = document.getElementById('film-dot');
    if (!d) { d = document.createElement('div'); d.id = 'film-dot'; d.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;border-radius:50%'; (document.querySelector('dialog[open]') ?? document.body).append(d); document.body.append(d); }
    if (x === null) return void d.remove();
    const s = kind === 'touch' ? 44 : 18;
    d.style.width = d.style.height = s + 'px';
    d.style.background = document.documentElement.dataset.mode === 'paper' ? 'rgba(18,19,17,' + (down ? .3 : .16) + ')' : 'rgba(255,255,255,' + (down ? .38 : .2) + ')';
    d.style.transform = 'translate(' + (x - s / 2) + 'px,' + (y - s / 2) + 'px) scale(' + (down ? .86 : 1) + ')';
  };
})()`;

const DEVICES = {
  desktop: { width: 1440, height: 900, finger: false, scale: 1 },
  tablet: { width: 834, height: 1194, finger: true, scale: 1 },
  phone: { width: 390, height: 844, finger: true, scale: 2 },
};

async function studio(device, theme, more = {}) {
  const d = { ...DEVICES[device], ...more };
  const app = await openApp({ width: d.width, height: d.height, hover: !d.finger, scale: d.scale, quiet: true, rich: process.env.FILM_RICH === "1" });
  try {
    return await set(app, d, device, theme);
  } catch (e) {
    await app.close();
    throw e;
  }
}
async function set(app, d, device, theme) {
  if (d.finger) {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const m = (name, value) => ({ name, value });
    await app.send("Emulation.setEmulatedMedia", { features: [m("hover", "none"), m("pointer", "coarse"), m("any-hover", "none"), m("any-pointer", "coarse")] });
  }
  execFileSync(process.execPath, [join(here, "../demo/polish-review.mjs"), "--dir", dirname(app.hub)], { stdio: "inherit" });
  await app.send("Page.addScriptToEvaluateOnNewDocument", { source: CLOCK });
  await app.send("Animation.enable");
  const load = async () => {
    await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${theme === "light" ? "paper" : "ink"}&film&capsule=on` });
    await app.until(`typeof __pill !== 'undefined' && !!window.__film && !!document.querySelector('.app.r27')`, 30_000);
    await app.run(`document.fonts.ready.then(() => true)`);
    await wait(2500);
  };
  await load();
  const slow = async (n) => {
    await app.send("Animation.setPlaybackRate", { playbackRate: 1 / n });
    await app.run(`__slow(${n})`);
  };
  const frames = [];
  let rolling = false;
  let clock = 0;
  let taker = null;
  /** When each take began, and for how long it ran. */
  let takes = [];
  const roll = async () => {
    rolling = true;
    const t0 = performance.now();
    taker = (async () => {
      while (rolling) {
        const t = (performance.now() - t0) / SLOW;
        const { data } = await app.send("Page.captureScreenshot", { format: "jpeg", quality: 94, optimizeForSpeed: true });
        frames.push([clock + t, data]);
      }
      clock += (performance.now() - t0) / SLOW;
    })();
  };
  const cut = async () => {
    rolling = false;
    await taker;
  };
  /** Holds the picture on screen for `ms` of the film, at no cost. */
  const hold = async (ms) => {
    const { data } = await app.send("Page.captureScreenshot", { format: "jpeg", quality: 94 });
    frames.push([clock, data]);
    clock += ms;
    frames.push([clock, data]);
  };
  /** One take: `act` made on the slowed clock, and filmed for `ms` of true time. */
  const take = async (act, ms) => {
    takes.push([clock, ms]);
    await slow(SLOW);
    await roll();
    const from = performance.now();
    await act();
    await wait(Math.max(0, ms * SLOW - (performance.now() - from)));
    await cut();
    await slow(1);
    await wait(120);
  };
  const touch = (type, x, y) => app.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }] });
  /** A finger's drag through `points`, over `ms` of true time. */
  const drag = async (points, ms, { still = 0 } = {}) => {
    const [x0, y0] = points[0];
    await app.run(`__dot(${x0}, ${y0}, true, 'touch')`);
    await touch("touchStart", x0, y0);
    const from = performance.now();
    const whole = ms * SLOW;
    for (;;) {
      const p = Math.min(1, (performance.now() - from) / whole);
      const e = p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2;
      const at = e * (points.length - 1);
      const i = Math.min(points.length - 2, Math.floor(at));
      const k = at - i;
      const x = points[i][0] + (points[i + 1][0] - points[i][0]) * k;
      const y = points[i][1] + (points[i + 1][1] - points[i][1]) * k;
      await app.run(`__dot(${x}, ${y}, true, 'touch')`);
      await touch("touchMove", x, y);
      if (p >= 1) break;
      await wait(8);
    }
    if (still) await wait(still * SLOW);
    await touch("touchEnd");
    await app.run(`__dot(null)`);
  };
  /** A press on what `sel` names. */
  const press = async (sel) => {
    const b = await app.run(`(() => { const e = ${sel}; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    const kind = d.finger ? "touch" : "mouse";
    await app.run(`__dot(${b.x}, ${b.y}, true, '${kind}')`);
    if (d.finger) {
      await touch("touchStart", b.x, b.y);
      await wait(40);
      await touch("touchEnd");
    } else {
      await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: b.x, y: b.y });
      await app.send("Input.dispatchMouseEvent", { type: "mousePressed", x: b.x, y: b.y, button: "left", clickCount: 1 });
      await app.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: b.x, y: b.y, button: "left", clickCount: 1 });
    }
    setTimeout(() => app.run(`__dot(null)`).catch(() => {}), 1400);
  };
  const develop = (name) => {
    const dir = join(out, `.${name}`);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const lines = [];
    frames.forEach(([t, data], i) => {
      const f = join(dir, `${String(i).padStart(5, "0")}.jpg`);
      writeFileSync(f, Buffer.from(data, "base64"));
      const next = frames[i + 1]?.[0] ?? t + 400;
      lines.push(`file '${f}'`, `duration ${Math.max(0.001, (next - t) / 1000).toFixed(5)}`);
    });
    lines.push(`file '${join(dir, `${String(frames.length - 1).padStart(5, "0")}.jpg`)}'`);
    writeFileSync(join(dir, "list.txt"), lines.join("\n"));
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", join(dir, "list.txt"), "-vf", "fps=60,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p", "-c:v", "libx264", "-preset", "slow", "-crf", "17", "-movflags", "+faststart", join(out, `${name}.mp4`)]);
    // Each move in it as a strip of twelve moments, to look at without playing it.
    takes.forEach(([t, ms], i) => {
      const span = Math.min(ms, 1300) / 1000;
      execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-ss", (t / 1000).toFixed(3), "-t", span.toFixed(3), "-i", join(out, `${name}.mp4`), "-vf", `fps=${(12 / span).toFixed(4)},scale=${d.width > 900 ? 640 : 300}:-2,tile=${d.width > 900 ? "4x3" : "6x2"}`, "-frames:v", "1", "-q:v", "4", join(out, `${name}-move${i + 1}.jpg`)]);
    });
    console.log(`film ${name}: ${frames.length} frames, ${(clock / 1000).toFixed(1)}s`);
    rmSync(dir, { recursive: true, force: true });
    frames.length = 0;
    clock = 0;
    takes = [];
  };
  const picture = async (name) => writeFileSync(join(out, `${name}.png`), Buffer.from((await app.send("Page.captureScreenshot", { format: "png" })).data, "base64"));
  return { app, d, device, theme, load, hold, take, drag, press, develop, picture, reseed: () => execFileSync(process.execPath, [join(here, "../demo/polish-review.mjs"), "--dir", dirname(app.hub), "--asks"], { stdio: "inherit" }) };
}

/** The poster's card in its thread, drawn, and the thread at rest, all its agent says said: a press lands on it, not on what moves in under it. */
const CARD = `[...document.querySelectorAll('.th [data-deliverable]')].find((c) => c.querySelector('img')?.naturalWidth > 0)`;
async function atRest(app) {
  await app.until(`!!${CARD}`, 30_000);
  let was = "";
  let since = Date.now();
  for (const end = Date.now() + 150_000; Date.now() < end; await wait(150)) {
    const is = await app.run(`(() => { const c = ${CARD}; const l = c?.closest('.msgs'); return [Number(!/holds up from across a street/.test(l?.innerText ?? '')) + document.querySelectorAll('.th .live :is(.tk, .arun)').length, l?.scrollHeight, Math.round(c?.getBoundingClientRect().top ?? 0)].join(); })()`);
    if (is !== was) (was = is), (since = Date.now());
    else if (is.startsWith("0,") && Date.now() - since > 1200) return;
  }
  throw new Error(`the thread never came to rest: ${was}`);
}
const OPEN_ASK = `!!document.querySelector('.main.akv .akb .btn.pri')`;
const PRIMARY = `document.querySelector('.main.akv .akb .btn.pri')`;
const film = {
  /** Four asks, each left in its own way, one taken back, and the last: All clear. */
  async inbox(s) {
    const { app } = s;
    await app.run(`__film.quickReview()`);
    await app.until(OPEN_ASK, 15_000);
    await wait(900);
    await s.hold(700);
    const next = async () => (await app.until(OPEN_ASK, 10_000), await wait(700));
    await s.take(() => s.press(PRIMARY), 900);
    await next();
    await s.hold(500);
    await s.take(() => app.run(`(document.querySelector('.akv fieldset.aop label') ?? document.body).click()`).then(() => wait(260 * SLOW)).then(() => s.press(PRIMARY)), 1300);
    await next();
    await s.hold(500);
    // Undone: the film run backwards.
    await s.take(() => app.run(`[...document.querySelectorAll('button')].find((b) => /^Undo/.test(b.textContent.trim()))?.click()`), 1000);
    await wait(900);
    await s.hold(500);
    for (let i = 0; i < 2; i++) {
      await app.until(OPEN_ASK, 10_000);
      await wait(600);
      await s.take(() => s.press(PRIMARY), 700);
      await next().catch(() => {});
      await s.hold(250);
    }
    await s.take(() => s.press(PRIMARY), 1900);
    await s.hold(1400);
    s.develop(`1-inbox-${s.device}-${s.theme}`);
    await s.picture(`1-all-clear-${s.device}-${s.theme}`);
  },
  async connect(s) {
    const { app } = s;
    await app.run(`__film.connect('notion', 'maya@northwind.example')`);
    await app.until(`!!document.querySelector('.um-int-setup')`, 10_000);
    await s.hold(500);
    await s.take(() => app.until(`!!document.querySelector('.seal-row')`, 30_000), 2100);
    await s.hold(1200);
    s.develop(`2-connected-${s.device}-${s.theme}`);
    await s.picture(`2-connected-${s.device}-${s.theme}`);
    await app.run(`[...document.querySelectorAll('button')].find((b) => /^(Done|Close|Cancel)$/.test(b.textContent.trim()))?.click()`);
  },
  async pair(s) {
    const { app } = s;
    await app.run(`__film.openPairing()`);
    await app.until(`!!document.querySelector('.onb .pqr svg')`, 15_000);
    await wait(900);
    await s.hold(800);
    await s.take(() => app.run(`__film.setSamplePaired({ id: 'sample', name: "Maya's iPhone", os: 'iOS 27' })`), 1200);
    await s.hold(1200);
    s.develop(`2-paired-${s.device}-${s.theme}`);
    await s.picture(`2-paired-${s.device}-${s.theme}`);
  },
  async ready(s) {
    const { app } = s;
    await app.run(`__film.setSampleReady(false)`);
    await app.run(`__pill.onboarding.open('devices')`);
    await wait(1200);
    await s.hold(500);
    await app.run(`__film.setSampleReady(true)`);
    await s.take(() => app.run(`__pill.onboarding.open('ready')`), 1300);
    await s.hold(1200);
    s.develop(`2-setup-done-${s.device}-${s.theme}`);
    await s.picture(`2-setup-done-${s.device}-${s.theme}`);
  },
  /** A finger pulls the poster away: a little and back, then away into its card. */
  async pull(s) {
    const { app, d } = s;
    await app.run(`__film.files()`);
    await atRest(app);
    await app.run(`${CARD}.scrollIntoView({ block: 'center' })`);
    await atRest(app);
    await s.hold(500);
    await s.take(() => s.press(`${CARD}.querySelector('img')`), 900);
    const FULL = `!!document.querySelector('section.dlv:is([data-placement=mobile], [data-placement=fullpage]) .dla-stage:not([data-wait]) .dla-img')`;
    await app.until(FULL, 15_000);
    await wait(900);
    await s.hold(500);
    const x = d.width * 0.55;
    const y = d.height * 0.42;
    await s.take(() => s.drag([[x, y], [x + 6, y + 70], [x + 10, y + 96]], 420, { still: 120 }), 1100);
    if (!(await app.run(FULL))) throw new Error("a short pull closed the file");
    await s.hold(250);
    await s.take(() => s.drag([[x, y], [x - 24, y + 150], [x - 40, y + 250]], 620, { still: 60 }), 1500);
    await wait(900);
    if (await app.run(`!!document.querySelector('section.dlv:is([data-placement=mobile], [data-placement=fullpage])')`)) throw new Error("the file was not pulled away");
    await s.hold(900);
    s.develop(`3-pull-away-${s.device}-${s.theme}`);
    await s.picture(`3-back-in-its-card-${s.device}-${s.theme}`);
  },
  /** Beside its thread, Expanded, Compare, and all the way back. */
  async carry(s) {
    const { app } = s;
    await app.run(`__film.files()`);
    await atRest(app);
    await s.hold(400);
    await s.take(() => s.press(`${CARD}.querySelector('img')`), 800);
    // Under 900px of room beside it (an iPad upright) a file opens Expanded at once: no panel to go from, nor back to.
    const panel = s.device === "desktop";
    await app.until(`!!document.querySelector('.dlv[data-placement=${panel ? "panel" : "fullpage"}] .dla-stage:not([data-wait])')`, 15_000);
    await wait(900);
    await s.hold(600);
    const button = (re) => `[...document.querySelectorAll('.dlv .dlv-bar button')].find((b) => ${re}.test(b.getAttribute('aria-label') ?? b.title ?? ''))`;
    if (panel) await s.take(() => s.press(button("/^Expand/")), 900);
    await app.until(`!!document.querySelector('.dlv[data-placement=fullpage]')`, 15_000);
    await wait(700);
    await s.hold(600);
    await s.take(() => s.press(button("/^Compare/")), 900);
    await wait(1200);
    await s.hold(900);
    await s.picture(`3-compare-${s.device}-${s.theme}`);
    await s.take(() => s.press(button("/^Compare/")), 900);
    await wait(500);
    await s.hold(400);
    await s.take(() => s.press(`[...document.querySelectorAll('section.dlv .dlv-bar nav.u-cr a.u-cr-a')].at(-1)`), 900);
    await wait(500);
    await s.hold(800);
    s.develop(`3-panel-full-compare-${s.device}-${s.theme}`);
  },
};
const FULL = `!!document.querySelector('section.dlv:is([data-placement=mobile], [data-placement=fullpage]) .dla-stage:not([data-wait]) .dla-img')`;
const AWAY = `!document.querySelector('section.dlv:is([data-placement=mobile], [data-placement=fullpage])')`;
const toFull = async (s) => {
  const { app } = s;
  await app.run(`__film.files()`);
  await atRest(app);
  await app.run(`${CARD}.scrollIntoView({ block: 'center' })`);
  await atRest(app);
  await app.run(`${CARD}.querySelector('img').click()`);
  await app.until(FULL, 15_000);
  await wait(900);
};
const landedIn = async (s, name) => {
  await wait(900);
  if (!(await s.app.run(AWAY))) throw new Error("the file was not pulled away");
  await s.hold(900);
  s.develop(`${name}-${s.device}-${s.theme}`);
};
/** Compare, left for Expanded: one row of tools at a time. */
film.compare = async (s) => {
  const { app } = s;
  await app.run(`__film.files()`);
  await atRest(app);
  await app.run(`${CARD}.querySelector('img').click()`);
  await app.until(`!!document.querySelector('.dlv[data-placement=panel] .dla-stage:not([data-wait])')`, 15_000);
  await wait(700);
  const button = (re) => `[...document.querySelectorAll('.dlv .dlv-bar button')].find((b) => ${re}.test(b.getAttribute('aria-label') ?? b.title ?? ''))`;
  await app.run(`${button("/^Expand/")}.click()`);
  await app.until(`!!document.querySelector('.dlv[data-placement=fullpage]') && !document.documentElement.hasAttribute('data-morph')`, 15_000);
  await wait(700);
  await app.run(`${button("/^Compare/")}.click()`);
  await app.until(`!!document.querySelector('.dlv[data-placement=compare]') && !document.documentElement.hasAttribute('data-morph')`, 15_000);
  await wait(1200);
  await s.hold(700);
  await s.take(() => s.press(button("/^Compare/")), 900);
  await wait(500);
  await s.hold(900);
  s.develop(`4-compare-to-expanded-${s.device}-${s.theme}`);
};
/** A quick flick: let go with its bars still in sight. */
film.flick = async (s) => {
  await toFull(s);
  await s.hold(500);
  const [x, y] = [s.d.width * 0.55, s.d.height * 0.42];
  await s.take(() => s.drag([[x, y], [x, y + 22], [x - 2, y + 78]], 110), 900);
  await landedIn(s, "4-quick-flick");
};
/** Pulled, not far enough, and caught again on its way home. */
film.retry = async (s) => {
  await toFull(s);
  await s.hold(500);
  const [x, y] = [s.d.width * 0.55, s.d.height * 0.42];
  await s.take(async () => {
    await s.drag([[x, y], [x + 6, y + 80], [x + 8, y + 112]], 380, { still: 90 });
    await wait(110 * SLOW);
    await s.drag([[x + 4, y + 40], [x - 16, y + 150], [x - 30, y + 250]], 560, { still: 60 });
  }, 2100);
  await landedIn(s, "4-retry-pull");
};
/** The end of Channel setup: the seal beside its words. */
film.channel = async (s) => {
  const { app } = s;
  await app.run(`(location.hash = '#/assistant/lines/setup/iMessage', true)`);
  await app.until(`!!document.querySelector('.uw')`, 15_000);
  const DONE = `!!document.querySelector('.uw-done .seal')`;
  const SKIP = `[...document.querySelectorAll('.uw button, .uw ~ * button')].find((b) => /^(Skip|Not now)/.test(b.textContent.trim()))`;
  await app.until(`${DONE} || !!${SKIP}`, 15_000);
  if (!(await app.run(DONE))) await app.run(`${SKIP}.click()`);
  await app.until(DONE, 10_000);
  await wait(1600);
  await s.picture(`4-channel-connected-${s.device}-${s.theme}`);
  console.log(`channel ${s.device}: ${await app.run(`(() => { const b = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); }; const h = document.querySelector('.uw-done-h'); return JSON.stringify({ row: b(h), seal: b(h.querySelector('.seal')), words: b(h.querySelector('.uw-done-w')), gap: getComputedStyle(h).columnGap, align: getComputedStyle(h).alignItems }); })()`)}`);
};
/** Each moment as it stands once over, on this device and in this light. */
film.stills = async (s) => {
  const { app } = s;
  const at = `${s.device}-${s.theme}`;
  await app.run(`__film.quickReview()`);
  for (let i = 0; i < 4; i++) {
    await app.until(OPEN_ASK, 15_000);
    await wait(700);
    if (!i) await s.picture(`still-1-ask-${at}`);
    await app.run(`${PRIMARY}.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })), ${PRIMARY}.click()`);
    await wait(500);
  }
  await app.until(`!!document.querySelector('.aclr')`, 10_000);
  await app.until(`!document.querySelector('.u-toast-item')`, 12_000).catch(() => {});
  await wait(1200);
  await s.picture(`still-1-clear-${at}`);
  await app.run(`__film.connect('notion', 'maya@northwind.example')`);
  await app.until(`!!document.querySelector('.seal-row')`, 15_000);
  await wait(1500);
  await s.picture(`still-2-connected-${at}`);
  await s.load();
  await app.run(`__film.openPairing()`);
  await app.until(`!!document.querySelector('.onb .pqr svg')`, 15_000);
  await app.run(`__film.setSamplePaired({ id: 'sample', name: "Maya's iPhone", os: 'iOS 27' })`);
  await wait(1500);
  await app.run(`document.querySelector('.ppj')?.scrollIntoView({ block: 'center' })`);
  await wait(300);
  await s.picture(`still-2-paired-${at}`);
  await app.run(`__film.finishSetup()`);
  await app.until(`!!document.querySelector('.onb-seal')`, 10_000);
  await wait(1500);
  await s.picture(`still-2-ready-${at}`);
};
/** What is filmed where. */
const PLAN = [
  ["desktop", "dark", ["inbox", "connect", "pair", "ready", "carry", "compare", "channel", "stills"]],
  ["desktop", "light", ["stills"]],
  ["phone", "light", ["stills"]],
  ["tablet", "dark", ["stills"]],
  ["phone", "dark", ["inbox", "pull", "flick", "retry", "pair", "channel", "stills"]],
  ["tablet", "light", ["pull", "connect", "carry", "stills"]],
];
let bad = 0;
for (const [device, theme, films, more] of PLAN) {
  const wanted = films.filter((f) => !only.length || only.includes(f) || only.includes(`${f}:${device}`) || only.includes(`${f}:${device}:${theme}`));
  if (!wanted.length) continue;
  const s = await studio(device, theme, more);
  try {
    for (const f of wanted) {
      try {
        await s.load();
        await film[f](s);
        if (f === "inbox") s.reseed();
      } catch (e) {
        bad++;
        console.error(`FAIL ${f} on ${device}: ${e?.message ?? e}`);
        await s.picture(`FAIL-${f}-${device}`).catch(() => {});
      }
    }
  } finally {
    await s.app.close();
  }
}
process.exit(bad ? 1 : 0);
