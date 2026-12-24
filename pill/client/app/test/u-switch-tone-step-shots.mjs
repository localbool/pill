// Pictures and measures of the kit's switch (`.u-switch`, and the Toggle's track drawn as its ::after under a finger
// and on the phone) as a flat tone step, no ring (itm_01MAF4WF0QFFVCPWDAGZG1ZV9C; rules: Pill geometry, flat tone
// steps & unified composers), for the UI quality gate's look by eye (engineering/ui-quality-gate, Layers 2 and 3).
//
// The real app on a real hub (demo/run.mjs), drawn twice: BEFORE (`BEFORE_DIST`, the app built from origin/main's
// unified.css) and AFTER (dist/, this branch). At the desktop (1440x900, a mouse), a tablet upright (834x1194, a finger)
// and a phone (390x844, a finger), in Ink (Dark) and Paper (Light), on:
//   - the ground: a Settings page with switches (the first of ROUTES that draws the most), off, on and disabled; one
//     switch is turned on by a click when none is, and one off switch is disabled by its attribute when none is (said
//     in facts.json as `forced`);
//   - a panel: Usage's Share card sheet (`.u-sheet-in.u-on-panel`), Hide handle off, then on (and, at the desktop,
//     disabled by its attribute);
//   - under a mouse (the desktop, and the tablet with a trackpad: `pointer: coarse` and `hover: hover`): the pointer on
//     an off switch of the ground page, and on the words of the Share card's Hide handle row;
//   - a Dark frame under a Light root (`.pd[data-mode=ink]` in `html[data-mode=paper]`), measured, no picture;
//   - Windows' forced colors: the ground page at the desktop, the Share card on the phone;
//   - right to left: the ground page again with `dir=rtl` on the root (Ink);
//   - standing alone, outside a Toggle's row (AFTER alone, every view, both modes, left to right and right to left):
//     Voice's Skip short dictations (settings/Dictation.tsx), a project's places (settings/ProjectParts.tsx) and Hive
//     Review's Disable when inactive (wiki/HiveReviewModal.tsx), each as it is and once pressed.
// Measured on every switch drawn (computed style, AFTER held to it, BEFORE said for the record):
//   - no box-shadow and no border on the switch or its drawn ::after track;
//   - the off track, laid over the surface it sits on (each layer under it composited), stands off that surface by a
//     contrast of at least TRACK_MIN (DIM_MIN once dimmed), and its knob off the track by KNOB_MIN (WCAG 1.4.11's 3:1
//     for a part of a control), under the mouse too;
//   - under the mouse the drawn track is `--u-switch-track-hover`, a Toggle's 44px button stays transparent, and a
//     switch that is busy or disabled takes no step;
//   - the switch's own size and its knob's place in it the same as BEFORE's, left to right (right to left the knob is on
//     the other side since itm_01MAFY6G3HVXCJHE8B3DX5AEWJ, so a BEFORE from before that is no measure of it);
//   - standing alone, the knob 3px from its track's start while off and from its end while on, by the words' direction.
// Every measure is said (`facts.json`, `contrast.md`); one that misses is said again at the end and the run exits 1.
// Side-by-side BEFORE | AFTER pictures (`compare-*.png`, whole; `zoom-*.png`, a close crop round the switches;
// `states.png`, every state on both surfaces in both modes, cropped from the same pictures) are drawn by the same
// Chrome. Not a test of the suite.
//
//   CHROME=… BEFORE_DIST=<dist built from main> node test/u-switch-tone-step-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { openApp } from "./browser.mjs";

const out = resolve(process.argv[2] ?? "u-switch-shots");
mkdirSync(out, { recursive: true });
const BEFORE_DIST = process.env.BEFORE_DIST ? resolve(process.env.BEFORE_DIST) : "";
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const TRACK_MIN = 1.5;
const DIM_MIN = 1.18;
const KNOB_MIN = 3;
const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
];
const MODES = ["ink", "paper"];
const ROUTES = ["/settings/models/claude-code", "/settings/notifications", "/settings/voice", "/settings/general", "/settings/models/codex", "/settings/devices", "/settings/places"];
const BUILDS = BEFORE_DIST ? [["before", BEFORE_DIST], ["after", ""]] : [["after", ""]];

const facts = [];
const misses = [];
const shots = {}; // name -> { before, after, view, crop }
const measured = {}; // `${build} ${name}` -> switches
const cells = {}; // `${mode} ${surface} ${state}` -> { before, after }: { file, rect } at the desktop
function hold(at, what, ok, got) {
  facts.push({ at, what, ok: !!ok, got });
  if (!ok) misses.push(`${at}: ${what} ${J(got)}`);
  console.log(`${ok ? "ok  " : "MISS"} ${at}: ${what} ${J(got)}`);
}
async function attempt(name, fn) {
  try {
    await fn();
  } catch (e) {
    misses.push(`${name}: did not draw (${String(e.message).slice(0, 300)})`);
    console.log(`MISS ${name}: did not draw: ${String(e.message).slice(0, 300)}`);
  }
}

/** Every switch drawn in `scope`, measured: its look (computed), the surface under it (composited), contrasts, geometry. */
const MEASURE = (scope) => `(() => {
  const cv = document.createElement('canvas'); cv.width = cv.height = 1;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  const rgba = (c) => {
    if (!c || c === 'none') return [0, 0, 0, 0];
    cx.clearRect(0, 0, 1, 1); cx.fillStyle = 'rgba(0,0,0,0)'; cx.fillStyle = c; cx.fillRect(0, 0, 1, 1);
    const d = cx.getImageData(0, 0, 1, 1).data; return [d[0] / 255, d[1] / 255, d[2] / 255, d[3] / 255];
  };
  const over = (top, under) => { const a = top[3]; return [0, 1, 2].map((i) => top[i] * a + under[i] * (1 - a)).concat(1); };
  const lum = (c) => { const f = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return Math.round(((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)) * 100) / 100; };
  const hex = (c) => '#' + c.slice(0, 3).map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
  /** The surface under 'el': each background up to the first opaque one, composited from the bottom. */
  const surface = (el) => {
    const layers = [];
    for (let e = el; e; e = e.parentElement) {
      const c = rgba(getComputedStyle(e).backgroundColor);
      if (c[3] > 0) layers.push(c);
      if (c[3] >= 1) break;
    }
    let s = layers.length && layers[layers.length - 1][3] >= 1 ? layers.pop() : rgba(getComputedStyle(document.documentElement).getPropertyValue('--u-ground'));
    for (let i = layers.length - 1; i >= 0; i--) s = over(layers[i], s);
    return s;
  };
  const role = (host, s) => {
    const names = ['--u-ground', '--u-panel', '--u-control', '--u-control-g'];
    const p = document.createElement('i'); p.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden'; host.appendChild(p);
    const hits = names.filter((n) => { p.style.background = 'var(' + n + ')'; const c = rgba(getComputedStyle(p).backgroundColor); return c.slice(0, 3).every((v, i) => Math.abs(v - s[i]) < 2.5 / 255); });
    p.remove();
    return hits.map((n) => n.slice(4)).join('|') || 'other';
  };
  const r1 = (n) => Math.round(n * 10) / 10;
  return [...document.querySelectorAll(${J(`${scope} .u-switch`)})].filter((el) => el.getClientRects().length && el.getBoundingClientRect().width > 0).map((el) => {
    const cs = getComputedStyle(el);
    const af = getComputedStyle(el, '::after');
    const drawn = af.content && af.content !== 'none' && af.content !== 'normal';
    const t = drawn ? af : cs;
    const under = surface(drawn ? el : el.parentElement);
    // A switch that cannot be pressed is dimmed whole: its track and its knob, each drawn, then laid over the surface.
    const dim = (c) => over([c[0], c[1], c[2], parseFloat(cs.opacity)], under);
    const solid = over(rgba(t.backgroundColor), under);
    const track = dim(solid);
    const knobEl = el.querySelector(':scope > i');
    const knob = knobEl ? dim(over(rgba(getComputedStyle(knobEl).backgroundColor), solid)) : null;
    const whole = (st, side, a, b) => parseFloat(st[side]) + (st.boxSizing === 'border-box' ? 0 : [a, b].reduce((n, x) => n + parseFloat(st['padding' + x]) + parseFloat(st['border' + x + 'Width']), 0));
    const b = el.getBoundingClientRect();
    const k = knobEl?.getBoundingClientRect();
    const label = (el.getAttribute('aria-label') || document.getElementById(el.getAttribute('aria-labelledby') || '')?.textContent || el.closest('.u-toggle')?.querySelector('.u-toggle-n')?.textContent || '').trim().slice(0, 48);
    return {
      label,
      checked: el.getAttribute('aria-checked') === 'true',
      disabled: el.disabled || el.getAttribute('aria-disabled') === 'true',
      alone: !el.closest('.u-toggle'),
      rtl: cs.direction === 'rtl',
      forced: el.dataset.forced === '1',
      hovered: matchMedia('(hover: hover)').matches && (el.closest('.u-toggle') ?? el).matches(':hover'),
      drawnAfter: !!drawn,
      shadow: [cs.boxShadow, drawn ? af.boxShadow : 'none'],
      border: [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth].concat(drawn ? [af.borderTopWidth, af.borderRightWidth, af.borderBottomWidth, af.borderLeftWidth] : []),
      radius: t.borderTopLeftRadius,
      size: drawn ? [r1(whole(af, 'width', 'Left', 'Right')), r1(whole(af, 'height', 'Top', 'Bottom'))] : [r1(b.width), r1(b.height)],
      box: [r1(b.width), r1(b.height)],
      knobAt: k ? [r1(k.left - b.left), r1(k.top - b.top), r1(k.width)] : null,
      rect: [r1(b.left), r1(b.top), r1(b.width), r1(b.height)],
      surface: hex(under),
      on: role(el.parentElement, under),
      track: hex(track),
      knob: knob ? hex(knob) : null,
      trackVsSurface: ratio(track, under),
      knobVsTrack: knob ? ratio(knob, track) : null,
    };
  });
})()`;

const PAGE = `!!document.querySelector('.us-page #us-t')?.textContent`;
const COUNT = `[...document.querySelectorAll('.us-page .u-switch')].filter((e) => e.getClientRects().length).length`;

/** Windows' forced colors in the system's palette for `look` (dark or light), or none. */
const forcedColors = (app, look) => app.send("Emulation.setEmulatedMedia", { features: look ? [{ name: "forced-colors", value: "active" }, { name: "prefers-color-scheme", value: look }] : [] });
/** The view's size and its finger, held to: a tablet or phone whose pointer is not coarse draws the desktop's switch. */
async function prepare(app, at, width, height, finger) {
  await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: width <= 600 });
  await app.send("Emulation.setTouchEmulationEnabled", { enabled: finger, maxTouchPoints: finger ? 5 : 1 });
  if (!finger) return;
  const coarse = await app.until(`matchMedia('(pointer: coarse) and (hover: none)').matches`, 5000).then(() => true, () => false);
  hold(at, "a coarse pointer that does not hover", coarse, coarse);
}
/** A tablet with a trackpad, said at launch (as browser.mjs HOVER_FLAGS says a mouse; CDP emulates no pointer): its pointer coarse, and it hovers. */
const TRACKPAD = ["--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=2,availablePointerTypes=2"];
async function load(app, mode, route) {
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col, .main')`, 30_000);
  await wait(500);
  if (route) {
    await app.run(`location.hash = ${J(route)}`);
    await app.until(PAGE, 15_000);
    await wait(900);
  }
}
async function shoot(app, build, name, view, scope) {
  await wait(450);
  const file = `${name}-${build}.png`;
  await app.shot(join(out, file));
  const sw = await app.run(MEASURE(scope));
  measured[`${build} ${name}`] = sw;
  const crop = sw.length ? sw.reduce((u, s) => [Math.min(u[0], s.rect[0]), Math.min(u[1], s.rect[1]), Math.max(u[2], s.rect[0] + s.rect[2]), Math.max(u[3], s.rect[1] + s.rect[3])], [1e9, 1e9, -1e9, -1e9]) : null;
  shots[name] ??= { view };
  shots[name][build] = file;
  if (build === "after" || !shots[name].crop) shots[name].crop = crop;
  console.log(`shot ${file}: ${sw.length} switch(es)`);
  return sw;
}
/** AFTER's holds on every switch drawn; BEFORE's are said only. */
function judge(build, at, sw) {
  if (build !== "after") return;
  hold(at, "a switch is drawn", sw.length > 0, sw.length);
  for (const s of sw) {
    const who = `"${s.label}"${s.checked ? " on" : " off"}${s.disabled ? " disabled" : ""}`;
    hold(at, `${who}: no box-shadow on the switch or its track`, s.shadow.every((v) => v === "none"), s.shadow);
    hold(at, `${who}: no border`, s.border.every((v) => v === "0px"), s.border);
    hold(at, `${who}: a capsule`, parseFloat(s.radius) >= s.size[1] / 2, [s.radius, s.size]);
    if (!s.checked && s.disabled) hold(at, `${who}: dimmed, its track stands off its surface (${s.on} ${s.surface} -> ${s.track}) >= ${DIM_MIN}`, s.trackVsSurface >= DIM_MIN, s.trackVsSurface);
    if (!s.checked && !s.disabled) {
      hold(at, `${who}: off track stands off its surface (${s.on} ${s.surface} -> ${s.track}) >= ${TRACK_MIN}`, s.trackVsSurface >= TRACK_MIN, s.trackVsSurface);
      if (s.knob) hold(at, `${who}: knob off the track (${s.knob} on ${s.track}) >= ${KNOB_MIN}`, s.knobVsTrack >= KNOB_MIN, s.knobVsTrack);
    }
  }
}

/** The pointer moved to the middle of the element `el` gives (an expression), or off every control when there is none. */
async function point(app, el) {
  const at = el ? await app.run(`(() => { const b = (${el})?.getBoundingClientRect(); return b && { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`) : { x: 0, y: 0 };
  if (!at) throw new Error(`nothing to point at: ${el}`);
  await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
  await wait(300);
}
/** What the switch `el` gives draws: its button's own background, its track's (the ::after when that draws it), its knob's, and the two tokens as they are round it. */
const DRAWS = (el) => `(() => {
  const s = ${el};
  const p = document.createElement('i'); p.style.cssText = 'position:absolute;width:0;height:0'; s.parentElement.appendChild(p);
  const token = (v) => { p.style.background = v; return getComputedStyle(p).backgroundColor; };
  const af = getComputedStyle(s, '::after');
  const drawn = af.content && af.content !== 'none' && af.content !== 'normal';
  const got = { after: !!drawn, button: getComputedStyle(s).backgroundColor, track: (drawn ? af : getComputedStyle(s)).backgroundColor, image: (drawn ? af : getComputedStyle(s)).backgroundImage, knob: getComputedStyle(s.querySelector(':scope > i')).backgroundColor, rest: token('var(--u-switch-track)'), hover: token('var(--u-switch-track-hover)'), dull: token('var(--u-text-2)') };
  p.style.forcedColorAdjust = 'none';
  Object.assign(got, { edge: token('ButtonText'), fill: token('Highlight'), onFill: token('HighlightText') });
  p.remove();
  return got;
})()`;
const CLEAR = "rgba(0, 0, 0, 0)";
/** The pointer on `target`: the off switch `sw` gives steps its track and knob, its button never painted; busy or disabled, it does not. */
async function hovers(app, build, at, which, target) {
  await point(app, target);
  if (build !== "after") return;
  // Marked, so it is the same switch once it is disabled too.
  await app.run(`(() => { document.querySelector('[data-tried]')?.removeAttribute('data-tried'); (${which}).dataset.tried = '1'; return true; })()`);
  const sw = `document.querySelector('[data-tried]')`;
  const d = await app.run(DRAWS(sw));
  hold(at, "under the pointer the track is --u-switch-track-hover", d.track === d.hover && d.hover !== d.rest, [d.track, d.rest]);
  hold(at, "under the pointer the knob steps with it", d.knob !== d.dull, [d.knob, d.dull]);
  if (d.after) hold(at, "the Toggle's 44px button stays transparent under the pointer", d.button === CLEAR, d.button);
  for (const [what, on, off] of [
    ["busy", "s.setAttribute('aria-busy', 'true')", "s.removeAttribute('aria-busy')"],
    ["disabled", "s.disabled = true", "s.disabled = false"],
  ]) {
    await app.run(`(() => { const s = ${sw}; ${on}; return true; })()`);
    await wait(250);
    const still = await app.run(DRAWS(sw));
    hold(at, `${what}, it takes no step under the pointer`, still.track === still.rest && still.knob === still.dull, [still.track, still.knob]);
    await app.run(`(() => { const s = ${sw}; ${off}; return true; })()`);
  }
  await wait(250);
}
/** One state of the desktop's switches kept for the board of states: where its switch is in the picture. */
function cell(build, mode, surface, state, name, s) {
  if (s) ((cells[`${mode} ${surface} ${state}`] ??= {})[build] = { file: `${name}-${build}.png`, rect: s.rect });
}
const FREE_OFF = `[...document.querySelectorAll('.us-page .u-switch')].find((e) => e.getClientRects().length && e.getAttribute('aria-checked') !== 'true' && !e.disabled && e.getAttribute('aria-disabled') !== 'true')`;
const CARD = `document.querySelector('.uu-sheet[role=dialog]')`;
/** Usage's Share card open, its Hide handle switch in view. */
async function openCard(app, mode) {
  await load(app, mode, null);
  await app.run(`__pill.go({ project: null, screen: { kind: "usage" } })`);
  const uz = `document.querySelector('.uu-host')`;
  await app.until(`!!${uz}?.querySelector('.u-bar button[aria-label="Share card"], .u-bar button')`, 20_000);
  await wait(600);
  await app.run(`(() => { const b = ${uz}.querySelector('.u-bar button[aria-label="Share card"]') ?? [...${uz}.querySelectorAll('.u-bar button')].find((x) => x.textContent.trim() === 'Share'); b?.click(); return !!b; })()`);
  await app.until(`!!${CARD}?.querySelector('.uu-card svg') && !!${CARD}.querySelector('.u-switch')`, 15_000);
  await app.run(`(() => { const s = ${CARD}.querySelector('.u-switch'); s.scrollIntoView({ block: 'center' }); document.activeElement?.blur?.(); return true; })()`);
}
/** The ground page in the states asked for, its first switch in view. */
async function openGround(app, mode, route, at) {
  await load(app, mode, route);
  const did = await states(app);
  if (did.length) console.log(`states ${at}: ${did.join("; ")}`);
  await app.run(`(() => { const s = document.querySelector('.us-page .u-switch'); s?.scrollIntoView({ block: 'center' }); return !!s; })()`);
}
/** Windows' forced colors: off is hollow with an edge, on is filled, each in the system's own colours. */
function judgeForced(build, at, d, on) {
  if (build !== "after") return;
  if (on) hold(at, "on: the track is filled with Highlight, its knob HighlightText", d.track === d.fill && d.knob === d.onFill && d.image === "none", [d.track, d.knob, d.image]);
  else hold(at, "off: the track is hollow with a ButtonText edge, its knob ButtonText", d.track === d.edge && d.knob === d.edge && /linear-gradient/.test(d.image), [d.track, d.knob, d.image]);
  if (d.after) hold(at, "the Toggle's 44px button stays transparent", d.button === CLEAR, d.button);
}

/** The ground page: the first of ROUTES with the most switches drawn, at this view (asked once per app). */
async function pickRoute(app) {
  let best = null;
  for (const route of ROUTES) {
    try {
      await load(app, "ink", route);
      const n = await app.run(COUNT);
      console.log(`route ${route}: ${n} switch(es)`);
      if (n > (best?.n ?? 0)) best = { route, n };
      if (n >= 3) break;
    } catch (e) {
      console.log(`route ${route}: ${String(e.message).slice(0, 120)}`);
    }
  }
  return best?.route ?? null;
}
/**
 * Off, on and disabled on the ground page, whatever the seed left: switches turned by a click (as a member does) until
 * at least one is on and two are off, then, when none is disabled, the last off one disabled by its attribute (said in
 * facts.json as `forced`). Waits for each switch to settle (no aria-busy) before it returns.
 */
async function states(app) {
  return app.run(`(async () => {
    const sw = () => [...document.querySelectorAll('.us-page .u-switch')].filter((e) => e.getClientRects().length);
    const name = (e) => e.getAttribute('aria-label') || document.getElementById(e.getAttribute('aria-labelledby') || '')?.textContent?.trim() || '?';
    const on = (e) => e.getAttribute('aria-checked') === 'true';
    const free = (e) => !e.disabled && e.getAttribute('aria-disabled') !== 'true';
    const settle = async (ok) => { for (let i = 0; i < 60 && !ok(); i++) await new Promise((r) => setTimeout(r, 100)); await new Promise((r) => setTimeout(r, 300)); };
    const did = [];
    if (!sw().some(on)) {
      const e = sw().find(free);
      if (e) { e.click(); did.push('clicked on: ' + name(e)); await settle(() => on(e) && e.getAttribute('aria-busy') !== 'true'); }
    }
    for (let guard = 0; guard < 4 && sw().filter((e) => !on(e)).length < 2; guard++) {
      const ons = sw().filter((e) => on(e) && free(e));
      if (ons.length < 2) break;
      const e = ons[ons.length - 1];
      e.click(); did.push('clicked off: ' + name(e));
      await settle(() => !on(e) && e.getAttribute('aria-busy') !== 'true' && free(e));
    }
    if (!sw().some((e) => !free(e))) {
      const offs = sw().filter((x) => !on(x));
      const e = offs.length > 1 ? offs[offs.length - 1] : null;
      if (e) { e.disabled = true; e.setAttribute('aria-disabled', 'true'); e.dataset.forced = '1'; did.push('disabled by attribute: ' + name(e)); }
    }
    document.activeElement?.blur?.();
    return did;
  })()`);
}

for (const [view, width, height, finger] of VIEWS) {
  let route = null;
  for (const [build, dist] of BUILDS) {
    const app = await openApp({ width, height, hover: !finger, dist });
    try {
      await prepare(app, `${view} ${build}`, width, height, finger);
      route ??= await pickRoute(app);
      hold(`${view} ${build}`, "the ground page", !!route, route);
      for (const mode of MODES) {
        const look = mode === "ink" ? "dark" : "light";
        const tag = (s, v = view) => `${s}-${v}-${look}`;

        if (route)
          await attempt(`${tag("ground")} ${build}`, async () => {
            await openGround(app, mode, route, `${tag("ground")} ${build}`);
            const sw = await shoot(app, build, tag("ground"), view, ".us-page");
            judge(build, `${tag("ground")} ${build}`, sw);
            if (view !== "desktop") return;
            cell(build, look, "ground", "off", tag("ground"), sw.find((s) => !s.checked && !s.disabled));
            cell(build, look, "ground", "on", tag("ground"), sw.find((s) => s.checked && !s.disabled));
            cell(build, look, "ground", "disabled", tag("ground"), sw.find((s) => !s.checked && s.disabled));
            await hovers(app, build, `${tag("ground-hover")} ${build}`, FREE_OFF, FREE_OFF);
            const over = await shoot(app, build, tag("ground-hover"), view, ".us-page");
            judge(build, `${tag("ground-hover")} ${build}`, over);
            cell(build, look, "ground", "hover", tag("ground-hover"), over.find((s) => s.hovered && !s.checked && !s.disabled));
            await point(app, null);
          });

        await attempt(`${tag("panel")} ${build}`, async () => {
          await openCard(app, mode);
          const inSheet = await app.run(`${CARD}.classList.contains('u-sheet-in') && ${CARD}.classList.contains('u-on-panel')`);
          if (build === "after") hold(tag("panel"), "the share card is a panel sheet (.u-sheet-in.u-on-panel)", inSheet, inSheet);
          const scope = ".uu-sheet[role=dialog]";
          const sw = `${CARD}.querySelector('.u-switch')`;
          const off = await shoot(app, build, tag("panel"), view, scope);
          judge(build, `${tag("panel")} ${build}`, off);
          if (view === "desktop") {
            cell(build, look, "panel", "off", tag("panel"), off[0]);
            await hovers(app, build, `${tag("panel-hover")} ${build}`, sw, `${sw}.closest('.u-toggle').querySelector('.u-toggle-n')`);
            const over = await shoot(app, build, tag("panel-hover"), view, scope);
            judge(build, `${tag("panel-hover")} ${build}`, over);
            cell(build, look, "panel", "hover", tag("panel-hover"), over[0]);
            await point(app, null);
          }
          await app.run(`${sw}.click()`);
          await app.until(`${sw}.getAttribute('aria-checked') === 'true'`, 5000);
          await app.run(`document.activeElement?.blur?.()`);
          const on = await shoot(app, build, tag("panel-on"), view, scope);
          judge(build, `${tag("panel-on")} ${build}`, on);
          if (view === "desktop") {
            cell(build, look, "panel", "on", tag("panel-on"), on[0]);
            await app.run(`${sw}.click()`);
            await app.until(`${sw}.getAttribute('aria-checked') !== 'true'`, 5000);
            await app.run(`(() => { const s = ${sw}; s.disabled = true; s.dataset.forced = '1'; s.closest('.u-toggle').dataset.disabled = ''; document.activeElement?.blur?.(); return true; })()`);
            const dim = await shoot(app, build, tag("panel-disabled"), view, scope);
            judge(build, `${tag("panel-disabled")} ${build}`, dim);
            cell(build, look, "panel", "disabled", tag("panel-disabled"), dim[0]);
          }
        });

        // Windows' forced colors, in the system's palette for this mode: the ground page's own switches at the desktop,
        // the Share card's Toggle (its track an ::after) on the phone.
        if (route && view !== "tablet")
          await attempt(`${tag("forced")} ${build}`, async () => {
            await forcedColors(app, look);
            const name = tag(view === "desktop" ? "forced-ground" : "forced-panel");
            const at = `${name} ${build}`;
            if (view === "desktop") {
              await openGround(app, mode, route, at);
              await shoot(app, build, name, view, ".us-page");
              judgeForced(build, at, await app.run(DRAWS(FREE_OFF)), false);
              judgeForced(build, at, await app.run(DRAWS(`document.querySelector('.us-page .u-switch[aria-checked="true"]')`)), true);
            } else {
              await openCard(app, mode);
              const sw = `${CARD}.querySelector('.u-switch')`;
              await shoot(app, build, name, view, ".uu-sheet[role=dialog]");
              judgeForced(build, at, await app.run(DRAWS(sw)), false);
              await app.run(`${sw}.click()`);
              await app.until(`${sw}.getAttribute('aria-checked') === 'true'`, 5000);
              await shoot(app, build, `${name}-on`, view, ".uu-sheet[role=dialog]");
              judgeForced(build, at, await app.run(DRAWS(sw)), true);
            }
          });
        await forcedColors(app, null);
      }

      // A Dark frame under a Light root: the tokens are the frame's, not the root's.
      if (route && view === "desktop" && build === "after")
        await attempt(`dark-in-light ${build}`, async () => {
          await openGround(app, "paper", route, "dark-in-light");
          const framed = await app.run(`(() => { const f = document.querySelector('.us-page .u-switch').closest('.pd'); if (f) f.dataset.mode = 'ink'; return !!f && document.documentElement.dataset.mode; })()`);
          hold("dark-in-light", "a Dark frame under a Light root", framed === "paper", framed);
          await wait(400);
          const sw = await app.run(MEASURE(".us-page"));
          measured["after dark-in-light"] = sw;
          judge(build, "dark-in-light after", sw);
          const dark = (measured["after ground-desktop-dark"] ?? []).find((s) => !s.checked && !s.disabled);
          const here = sw.find((s) => !s.checked && !s.disabled);
          hold("dark-in-light", "off, drawn as in Dark", !!dark && here?.track === dark.track && here?.knob === dark.knob, [here?.track, here?.knob]);
        });

      // Right to left, in Ink: the ground page with the root's direction turned.
      if (route)
        await attempt(`rtl-${view} ${build}`, async () => {
          const at = `ground-rtl-${view}-dark`;
          await openGround(app, "ink", route, `${at} ${build}`);
          await app.run(`document.documentElement.setAttribute('dir', 'rtl')`);
          await wait(400);
          await app.run(`(() => { const s = document.querySelector('.us-page .u-switch'); s?.scrollIntoView({ block: 'center' }); return !!s; })()`);
          judge(build, `${at} ${build}`, await shoot(app, build, at, view, ".us-page"));
          await app.run(`document.documentElement.removeAttribute('dir')`);
        });
    } finally {
      await app.close();
    }
  }
}

// A tablet with a trackpad: the pointer is coarse, so a Toggle's button is its 44px target and its track the ::after, and
// it hovers. The step is the track's alone.
for (const [build, dist] of BUILDS) {
  const [, width, height] = VIEWS.find(([v]) => v === "tablet");
  const app = await openApp({ width, height, dist, chrome: TRACKPAD });
  try {
    for (const mode of MODES) {
      const name = `panel-hover-trackpad-${mode === "ink" ? "dark" : "light"}`;
      await attempt(`${name} ${build}`, async () => {
        await openCard(app, mode);
        const both = await app.run(`matchMedia('(pointer: coarse) and (hover: hover)').matches`);
        hold(`${name} ${build}`, "a coarse pointer that hovers", both, both);
        const sw = `${CARD}.querySelector('.u-switch')`;
        const after = (await app.run(DRAWS(sw))).after;
        hold(`${name} ${build}`, "the Toggle's track is drawn as its ::after", after, after);
        for (const [from, target] of [["the switch", sw], ["the row's words", `${sw}.closest('.u-toggle').querySelector('.u-toggle-n')`]]) {
          await point(app, null);
          await hovers(app, build, `${name} ${build}, from ${from}`, sw, target);
        }
        judge(build, `${name} ${build}`, await shoot(app, build, name, "tablet", ".uu-sheet[role=dialog]"));
        await point(app, null);
      });
    }
  } finally {
    await app.close();
  }
}

// A switch standing alone, outside a Toggle's row, left to right and right to left: AFTER alone, as it is and pressed.
const REVIEW = `document.querySelector('.u-sheet.wkr-sheet')`;
const ALONE = [
  {
    name: "alone-voice",
    scope: ".us-page .u-set-voice",
    sw: `document.querySelector('.us-page .u-set-voice .u-switch[aria-label="Skip short dictations"]')`,
    open: async (app, mode) => {
      await load(app, mode, "/settings/voice");
      // Skip short dictations is there while Cleanup is on.
      const clean = `document.querySelector('.us-page .u-set-voice .u-switch[aria-label="Clean up dictated text"]')`;
      await app.until(`!!${clean}`, 20_000);
      if ((await app.run(`${clean}.getAttribute('aria-checked')`)) !== "true") await app.run(`${clean}.click()`);
    },
  },
  {
    name: "alone-places",
    scope: ".pjp .ppl",
    sw: `[...document.querySelectorAll('.pjp .ppl .u-switch')].findLast((e) => !e.disabled)`,
    open: async (app, mode) => {
      await load(app, mode, null);
      await app.run(`location.hash = ${J(`#/settings/projects/${app.world.projects[0]}`)}; true`);
    },
  },
  {
    name: "alone-review",
    scope: ".u-sheet.wkr-sheet",
    sw: `${REVIEW}?.querySelector('.wkr-sw .u-switch')`,
    open: async (app, mode) => {
      await load(app, mode, null);
      await app.run(`__pill.go(${J({ project: app.world.projects[0], screen: { kind: "wiki" } })})`);
      const hive = `[...document.querySelectorAll('.wk .wk-hive, .u-sheet.wk-pagesheet .wk-hive')].find((e) => e.getClientRects().length)`;
      await app.until(`!!${hive} || !!document.querySelector('.wk .wk-bar .wk-pages')`, 20_000);
      await wait(800);
      if (!(await app.run(`!!${hive}`))) await app.run(`document.querySelector('.wk .wk-bar .wk-pages').click()`);
      await app.until(`!!${hive}`, 10_000);
      await app.run(`${hive}.click()`);
      const often = `${REVIEW}?.querySelector('.wkr-cad select')`;
      await app.until(`!!${often} && !${often}.disabled`, 15_000);
      // Its switch is there while a schedule is.
      if ((await app.run(`${often}.value`)) === "off") await app.run(`(() => { const s = ${often}; s.value = 'every_6h'; for (const t of ['input', 'change']) s.dispatchEvent(new Event(t, { bubbles: true })); return true; })()`);
    },
  },
];
for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, hover: !finger });
  try {
    await prepare(app, `alone-${view}`, width, height, finger);
    for (const mode of MODES)
      for (const { name, scope, sw, open } of ALONE)
        await attempt(`${name}-${view}-${mode}`, async () => {
          await open(app, mode);
          await app.until(`!!${sw}`, 20_000);
          for (const pressed of [false, true]) {
            if (pressed) {
              const was = await app.run(`${sw}.getAttribute('aria-checked')`);
              await app.run(`${sw}.click()`);
              await app.until(`${sw}?.getAttribute('aria-checked') === ${J(was === "true" ? "false" : "true")} && ${sw}.getAttribute('aria-busy') !== 'true' && !${sw}.disabled`, 15_000);
            }
            await app.run(`(() => { ${sw}.scrollIntoView({ block: 'center' }); document.activeElement?.blur?.(); return true; })()`);
            for (const dir of ["ltr", "rtl"]) {
              await app.run(`document.documentElement.${dir === "rtl" ? "setAttribute('dir', 'rtl')" : "removeAttribute('dir')"}; true`);
              const at = `${name}${pressed ? "-pressed" : ""}-${dir}-${view}-${mode === "ink" ? "dark" : "light"}`;
              const drawn = (await shoot(app, "after", at, view, scope)).filter((s) => s.alone);
              hold(at, "a switch standing alone, in the page's direction", drawn.length > 0 && drawn.every((s) => s.rtl === (dir === "rtl")), drawn.map((s) => [s.label, s.rtl]));
              for (const s of drawn) {
                const [left, , w] = s.knobAt;
                const right = Math.round((s.box[0] - left - w) * 10) / 10;
                const gap = s.checked === s.rtl ? left : right;
                hold(at, `"${s.label}" ${s.checked ? "on" : "off"}: its knob 3px from the track's ${s.checked ? "end" : "start"}`, Math.abs(gap - 3) <= 0.6 && left >= 0 && right >= 0, { left, right });
              }
            }
            await app.run(`document.documentElement.removeAttribute('dir'); true`);
          }
        });
  } finally {
    await app.close();
  }
}

// The switch's own size and its knob's place in it: AFTER as BEFORE, switch by switch (the look changes, never the
// geometry). Left to right alone: right to left the knob's side is its own measure (above), not BEFORE's.
if (BEFORE_DIST)
  for (const name of Object.keys(shots)) {
    if (name.startsWith("ground-rtl-")) continue;
    const b = measured[`before ${name}`];
    const a = measured[`after ${name}`];
    if (!a || !b) continue;
    const g = (s) => J([s.size, s.box, s.knobAt, s.checked]);
    const n = Math.min(a.length, b.length);
    const same = a.length === b.length && a.every((s, i) => g(s) === g(b[i]));
    hold(name, "geometry (size, tap box, knob's place) as before", same, same ? `${n} switch(es)` : { before: b.map(g), after: a.map(g) });
  }

// The contrast table: every off switch (at rest, under the pointer, dimmed), BEFORE and AFTER. Forced colors are the system's.
const lines = ["| screen | switch | state | on | surface | BEFORE track (vs surface) | AFTER track (vs surface) | AFTER knob vs track |", "|---|---|---|---|---|---|---|---|"];
for (const name of Object.keys(shots).filter((n) => !n.startsWith("forced-"))) {
  const a = measured[`after ${name}`] ?? [];
  const b = measured[`before ${name}`] ?? [];
  a.forEach((s, i) => {
    if (s.checked) return;
    const p = b[i];
    const state = s.disabled ? "disabled" : s.hovered ? "hover" : "off";
    lines.push(`| ${name} | ${s.label || "?"} | ${state} | ${s.on} | ${s.surface} | ${p ? `${p.track} (${p.trackVsSurface})` : "-"} | ${s.track} (${s.trackVsSurface}) | ${s.knobVsTrack ?? "-"} |`);
  });
}
writeFileSync(join(out, "contrast.md"), lines.join("\n") + "\n");

/** A picture's name in words: `panel-hover-desktop-dark` -> "Share card, pointer on the row · Desktop · Dark". */
const WORDS = {
  ground: "Settings", "ground-hover": "Settings, pointer on the switch", "ground-rtl": "Settings, right to left",
  panel: "Share card", "panel-on": "Share card, on", "panel-hover": "Share card, pointer on the row", "panel-disabled": "Share card, disabled",
  "forced-ground": "Settings, Windows high contrast", "forced-panel": "Share card, Windows high contrast",
};
const said = (name) => {
  const m = name.match(/^(.+)-(desktop|tablet|phone|trackpad)-(dark|light)(-on)?$/);
  const up = (w) => w[0].toUpperCase() + w.slice(1);
  return m ? `${WORDS[m[1]] ?? m[1]}${m[4] ? ", on" : ""} · ${m[2] === "trackpad" ? "Tablet with a trackpad" : up(m[2])} · ${up(m[3])}` : name;
};
// Side by side, BEFORE | AFTER, drawn by the same Chrome: the whole screen, and a close crop round its switches; then
// every state at once, each a crop of the same desktop pictures.
if (BEFORE_DIST) {
  const app = await openApp({ width: 1600, height: 1000, bare: true });
  const label = (t) => `<div style="font:600 14px/20px system-ui;color:#121311;margin:0 0 6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${t}</div>`;
  const page = (body) => `<!doctype html><html style="overflow:hidden"><body style="margin:0;padding:16px;overflow:hidden;background:#d9d9d4;display:flex;gap:16px;align-items:flex-start">${body}</body>`;
  const shotOf = async (html, file, cw, ch) => {
    const f = join(out, `${file}.html`);
    writeFileSync(f, html);
    await app.send("Emulation.setDeviceMetricsOverride", { width: cw, height: ch, deviceScaleFactor: 0, mobile: false });
    await app.send("Page.navigate", { url: pathToFileURL(f).href });
    await app.until(`[...document.images].every((i) => i.complete && i.naturalWidth > 0)`, 15_000);
    await wait(200);
    await app.shot(join(out, `${file}.png`));
  };
  try {
    for (const [name, s] of Object.entries(shots)) {
      if (!s.before || !s.after) continue;
      const [, vw, vh] = VIEWS.find(([v]) => v === s.view);
      const w = Math.min(vw, 720);
      const h = Math.round((vh * w) / vw);
      const pane = (t, f) => `<div style="width:${w}px">${label(t)}<img src="${pathToFileURL(join(out, f))}" style="display:block;width:${w}px;height:${h}px"></div>`;
      await shotOf(page(pane(`Before · ${said(name)}`, s.before) + pane(`After · ${said(name)}`, s.after)), `compare-${name}`, w * 2 + 48, h + 58);
      if (s.crop) {
        const pad = 56;
        const x = Math.max(0, Math.floor(s.crop[0] - pad));
        const y = Math.max(0, Math.floor(s.crop[1] - pad));
        const cw = Math.min(vw - x, Math.ceil(s.crop[2] - s.crop[0] + pad * 2), 560);
        const ch = Math.min(vh - y, Math.ceil(s.crop[3] - s.crop[1] + pad * 2), 420);
        const z = 2;
        const zp = (t, f) => `<div style="width:${cw * z}px">${label(t)}<div style="width:${cw * z}px;height:${ch * z}px;background:url('${pathToFileURL(join(out, f))}') -${x * z}px -${y * z}px / ${vw * z}px ${vh * z}px no-repeat"></div></div>`;
        // The images load as CSS backgrounds: wait on an <img> of each too.
        const pre = `<img src="${pathToFileURL(join(out, s.before))}" style="display:none"><img src="${pathToFileURL(join(out, s.after))}" style="display:none">`;
        await shotOf(page(pre + zp("Before", s.before) + zp("After", s.after)), `zoom-${name}`, cw * z * 2 + 48, ch * z + 58);
      }
    }
    const [, vw, vh] = VIEWS[0];
    const z = 3;
    const [cw, ch] = [60, 44];
    const STATES = ["off", "hover", "on", "disabled"];
    const crop = (c) => (c ? `<div style="width:${cw * z}px;height:${ch * z}px;background:url('${pathToFileURL(join(out, c.file))}') -${Math.round(c.rect[0] + c.rect[2] / 2 - cw / 2) * z}px -${Math.round(c.rect[1] + c.rect[3] / 2 - ch / 2) * z}px / ${vw * z}px ${vh * z}px no-repeat"></div><img src="${pathToFileURL(join(out, c.file))}" style="display:none">` : `<div style="width:${cw * z}px;height:${ch * z}px"></div>`);
    const rows = [["dark", "ground", "Dark · page"], ["dark", "panel", "Dark · panel"], ["light", "ground", "Light · page"], ["light", "panel", "Light · panel"]];
    const side = (build) => `<div>${label(build === "before" ? "Before" : "After")}<div style="display:grid;grid-template-columns:repeat(4,${cw * z}px);row-gap:8px">${STATES.map((t) => label(t === "hover" ? "Under the pointer" : t[0].toUpperCase() + t.slice(1))).join("")}${rows.map(([m, on]) => STATES.map((t) => `<div>${crop(cells[`${m} ${on} ${t}`]?.[build])}</div>`).join("")).join("")}</div></div>`;
    const names = `<div style="width:104px;white-space:nowrap;padding-top:60px">${rows.map(([, , t]) => `<div style="height:${ch * z + 8}px;display:flex;align-items:center;font:600 14px/20px system-ui;color:#121311">${t}</div>`).join("")}</div>`;
    const missing = rows.flatMap(([m, on]) => STATES.filter((t) => !cells[`${m} ${on} ${t}`]?.before || !cells[`${m} ${on} ${t}`]?.after).map((t) => `${m} ${on} ${t}`));
    hold("states", "every state on both surfaces in both modes", missing.length === 0, missing);
    await shotOf(page(names + side("before") + side("after")), "states", 104 + cw * z * 8 + 64, 32 + 60 + rows.length * (ch * z + 8));
  } finally {
    await app.close();
  }
}

writeFileSync(join(out, "facts.json"), J({ facts, misses, shots, measured }, null, 2));
console.log(`\n${lines.join("\n")}\n`);
console.log(`u-switch shots: ${Object.keys(shots).length} screens in ${out}; measures: ${facts.length}; misses: ${misses.length}`);
for (const m of misses) console.log(`MISS ${m}`);
process.exit(misses.length ? 1 : 0);
