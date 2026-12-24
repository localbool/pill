#!/usr/bin/env node
// Before and after for the kit's floating menus losing their box edge (itm_01MAEZBCNPZ8MSGD20PEA1082F, waves/active
// #50780, #51473, #51483; rul_01MACWFTBZBF11Q0BDW97AMY11) and its follow-up, one float tone everywhere
// (itm_01MAFMEE2ZN5R105VJAHY0E3P0; #52813, #52822): the built app against the demo hub, in Dark (ink) and Light
// (paper), on a Desktop (1440x900, a mouse), a Tablet (834x1194, a finger) and a Phone (390x844, a finger), at 2x.
//
//   thread-more    the thread's More menu (`.pop.upop[role=menu]`)
//   mention        the composer's @ picker (`.mnp.upop`)
//   start-in       New discussion's Start in (`.ntp-pop.upop`; the kit's Sheet on a phone)
//   place-picker   the composer's Where it runs picker (`.pkp.upop.plp`; `.pksh`, a sheet, on a phone)
//   dlv-more       a Deliverable's More menu (`.pop.upop.dlv-menu`)
//   office-menu    a spreadsheet's own menu (`.pop.upop.dlv-mb-pop`: the menu bar's first, or the folded Menus)
//   board-menu     a board channel's Options (`.upop.ab-menu`)
//   board-card     a board author's card (`.upop.ab-card`)
//   settings-pick  Settings › General › a resource's Who uses it sheet › Except (`.spk-p.upop`, over the sheet); on a
//                  phone the whole screen is the close-up, so its field, its name and the Dock are in the picture
//   settings-pick-short  the same on a short phone (375x667), nine projects and more, its field where the list fits
//                  neither under it nor over it whole (drawn last: the projects it makes are in no other scene)
//   settings-tip   Settings › General, a row's Help (`.us-tip.tipp.upop`)
//   kit-menu       Settings › General › Open on (the kit's `.u-menu`; its `.u-menu-sheet` on a phone)
//   model-picker   a new thread outside any project (a project's has no model to pick), the composer's model chip (the kit's `.u-mp`; its sheet on a phone)
//   context-menu   a thread row's context menu (`.cxm`; a right click, a held finger)
//   context-sub    that menu's Snooze submenu beside it (`.cxm-sub`; Desktop only: a finger's opens in place)
//   context-preview  the card a held finger lifts over it (`.cxm-pv`; Tablet and Phone only)
//   search         the search window (`.srw .pal`; Desktop and Tablet: a phone's search is a page)
//
// On a mouse, a menu's row (or the board card's second button) is hovered before the shot, and its tone on the surface
// measured (`row`: at rest and hovered); a hovered row under 1.08:1 is a finding, and so is a button whose hover does
// not step off its rest (under 1.04:1). On the @ list each mark's middle is measured against its row's (`marks`, a
// finding past 1.5px) and the box itself must not scroll (`boxBar`: its own scrollbar, a finding; the list scrolls
// inside it). The Settings picker over the phone's Dock is a finding (`overDock`,
// said for every surface: a menu may cover it), and so is one over its own field's name or not 8px off what it opened
// beside (`pick`). Letter tiles (Start in, Open on) under 1.05:1 on their surface are a finding (`tiles`), and on the
// cursor or selected row too (`tilesOn`: the lit rows as drawn, and a tile's own row lit for the reading where none is).
// A group's heading that does not start where its rows' words do is a finding (`insetOff`, past 0.5px). On a finger's
// frames nothing is under a pointer: a row of the board's menu lit as it opens is a finding (`lit`).
//
// "Before" is the base build itself (`--before-dist`: the app built from the base commit's sources, served by its own
// demo hub; `--before-label` names it on the sheets); "After" is `dist/`. A button
// (or the context menu a submenu opened from) that stands at least 1px clear of the surface is read past, as the gap between them holds the edge (`toneRaw` counts it); one the
// surface covers any of is not. Without
// `--before-dist` only "After" runs,
// and the script says so. The base build, where the change is CSS alone (a job has no Git): a patch from the head's
// sources to the base's, made where Git is (`git diff HEAD <base> -- pill/client/app/src > base.patch`), applied at the
// repository's root (`patch -p1 < base.patch`), `npx vite build --outDir dist-before --emptyOutDir`, then taken off
// again (`patch -p1 -R < base.patch`) before the head's tests. Each open surface is measured as drawn: its four border widths, its outline, its
// shadow, its background, and what it floats over, read at 12 points just outside its edges (a quarter, a half and
// three quarters along each), the least contrast between the two its `tone`. On Start in its letter tiles' contrast on
// the surface too, and on the desktop's Thread More whether it scrolls. A finding (exit 1), on "after": a border or an
// outline of 1px or more on a floating surface (a sheet's open foot aside); a floating surface (not a sheet) whose
// tone is under 1.08:1, shadow or not; a desktop Thread More that scrolls; no shots at all, or an "after" scene that was
// not reached. A "before" scene not reached is listed as `missing`. Every frame whole (`full/`), a close-up of each
// surface (`close/`), and one compare sheet per scene and mode (`sheet-<scene>-<mode>.png`: a row per frame, Before |
// After, in plain words for whoever signs them off); every number is in `audit.json` beside them, never on a sheet. A
// tone there reads past a see-through veil (the search window's, a sheet's scrim) to the page under it, so over one the
// edge as seen is stronger than its number.
//
//   CHROME=/path/to/chrome node test/upop-tone-step-shots.mjs --before-dist DIR [--before-label TEXT] [--out DIR]
//     [--frames desk,tab,phone] [--modes ink,paper] [--scenes thread-more,...]

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { seedShowcase } from "../demo/deliverables-showcase.mjs";
import { cmd } from "./deliverables-seed.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const flag = (name, fallback) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : fallback);
const OUT = resolve(flag("out", join(HERE, "out", "upop-tone-step-shots")));
const BEFORE_DIST = flag("before-dist", "") ? resolve(flag("before-dist", "")) : "";
const BEFORE_LABEL = flag("before-label", "base build");
const ONLY = flag("frames", "desk,tab,phone").split(",");
const MODES = flag("modes", "ink,paper").split(",");
const SCENES = flag("scenes", "thread-more,mention,start-in,place-picker,dlv-more,office-menu,board-menu,board-card,settings-pick,settings-pick-short,settings-tip,kit-menu,model-picker,context-menu,context-sub,context-preview,search").split(",");
const PASSES = BEFORE_DIST ? ["before", "after"] : ["after"];
if (!BEFORE_DIST) console.warn("upop-tone-step-shots: no --before-dist, so After alone: the sheets have no Before (see the header for the base build)");
/** The frames a scene is drawn in, where not every one: a phone's search is a page, a mouse lifts no preview. */
const SCENE_FRAMES = { search: ["desk", "tab"], "context-preview": ["tab", "phone"], "context-sub": ["desk"], "settings-pick-short": ["short"] };
const inFrame = (name, f) => (SCENE_FRAMES[name] ? SCENE_FRAMES[name].includes(f.name) : f.name !== "short");
for (const d of ["", "full", "close"]) mkdirSync(join(OUT, d), { recursive: true });
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** The least tone a floating surface may stand off what is under it, shadow or not (Opus 5.6 polish, #51473). */
const LEAST_TONE = 1.08;
/** The least a letter tile may stand off its surface (#52822 Minor 3), and a button's hover off its rest. */
const LEAST_TILE = 1.05;
const LEAST_HOVER_STEP = 1.04;
/** How far a mark's middle may sit from its row's (#51473: 4.5px low). */
const MOST_MARK_OFF = 1.5;
/** How far a heading's words may start from its rows' (Opus 5.6 polish, #55024: 2px and 4px). */
const MOST_INSET_OFF = 0.5;
/** The projects the short phone's list holds at least. */
const SHORT_PROJECTS = 9;

const FRAMES = [
  { name: "desk", label: "Desktop", width: 1440, height: 900, finger: false },
  { name: "tab", label: "Tablet", width: 834, height: 1194, finger: true },
  { name: "phone", label: "Phone", width: 390, height: 844, finger: true },
].filter((f) => ONLY.includes(f.name));
/** A short phone (an iPhone SE), drawn with the phone. */
const SHORT = { name: "short", label: "Short phone", width: 375, height: 667, finger: true };
const DRAWN = FRAMES.some((f) => f.name === "phone") ? [...FRAMES, SHORT] : FRAMES;
/** What each sheet is called for whoever signs it off. */
const TITLES = {
  "thread-more": "Thread menu (More)",
  mention: "Mention list (@)",
  "start-in": "Start in",
  "place-picker": "Where it runs",
  "dlv-more": "Deliverable menu (More)",
  "office-menu": "Spreadsheet menu",
  "board-menu": "Board channel options",
  "board-card": "Board author card",
  "settings-pick": "Settings: choosing projects",
  "settings-pick-short": "Settings: choosing projects on a short phone",
  "settings-tip": "Settings: help tip",
  "kit-menu": "Open on",
  "model-picker": "Model picker",
  "context-menu": "Thread context menu",
  "context-sub": "Thread context menu: Snooze",
  "context-preview": "Held thread preview",
  search: "Search",
};
const FINGER = ["--blink-settings=primaryHoverType=1,availableHoverTypes=1,primaryPointerType=2,availablePointerTypes=2"];

const audit = { base: BEFORE_DIST ? { dist: BEFORE_DIST, label: BEFORE_LABEL } : null, findings: [], missing: [], shots: [] };
/** Close-ups by `${scene}-${mode}`: { [frame]: { before, after } }. */
const closes = new Map();
let app;
let base = "";
let world = null;

const settle = async (ms = 450) => {
  await app.run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
  await sleep(ms);
};
async function frame(f, mode, hash = "") {
  await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 0, mobile: f.finger && f.width <= 600 });
  if (f.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await app.send("Page.navigate", { url: `${base}${mode === "paper" ? "?mode=paper" : ""}${hash}` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col, .u-dock, .th, .sh, .us-page') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await settle();
}
const go = async (project, screen) => {
  await app.run(`__pill.go({ project: ${J(project)}, screen: ${J(screen)} })`);
  await settle();
};
const escape = async () => {
  for (const type of ["keyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await settle(300);
};
const coarse = () => app.run(`matchMedia('(pointer: coarse)').matches`);
/** The middle of the first shown match, scrolled into the window. */
const centre = (sel) => app.run(`(() => { const el = [...document.querySelectorAll(${J(sel)})].find((e) => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden'); if (!el) return null; el.scrollIntoView({ block: 'nearest' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
/** A real press (a mouse's, or a finger's tap under touch emulation) at the middle of the first shown match. */
async function press(sel) {
  const at = await centre(sel);
  if (!at) return false;
  if (await coarse()) {
    await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: at.x, y: at.y }] });
    await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } else for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", clickCount: 1 });
  return true;
}
/** The mouse over the first shown match (a hover opens it); a finger taps it. */
async function hoverOrTap(sel) {
  if (await coarse()) return press(sel);
  const at = await centre(sel);
  if (!at) return false;
  await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y, button: "none", buttons: 0 });
  return true;
}
/** The DOM's own click on the first match (an Options mark only shown on hover; a link in a log). */
const clickJs = (sel) => app.run(`(() => { const el = [...document.querySelectorAll(${J(sel)})].find((e) => e.getClientRects().length); if (!el) return false; el.scrollIntoView({ block: 'nearest' }); el.click(); return true; })()`);
const shownExpr = (sel) => `[...document.querySelectorAll(${J(sel)})].some((e) => e.getClientRects().length && e.getBoundingClientRect().height > 8)`;
const until = (expr, ms = 15_000) => app.until(expr, ms).then(() => true, () => false);

/**
 * The open floating surface (the first shown of `sel`), measured: its box, borders, outline, shadow, background, and
 * what it floats over, read at 12 points just outside its edges (the first painted background under each), with the
 * least contrast among them; its letter tiles' contrast on it (Start in); whether it scrolls.
 */
const MEASURE = (sel) => `(() => {
  const el = [...document.querySelectorAll(${J(sel)})].find((e) => e.getClientRects().length && e.getBoundingClientRect().height > 8);
  if (!el) return null;
  const cs = getComputedStyle(el), r = el.getBoundingClientRect();
  // A mixed colour computes to \`color(srgb r g b / a)\`, its channels on 0..1: brought to rgb()'s 0..255.
  const rgb = (c) => { const m = c.match(/[\\d.]+/g); if (!m) return null; const [R, G, B, A = 1] = m.map(Number), k = c.startsWith('color(srgb ') ? 255 : 1; return { R: R * k, G: G * k, B: B * k, A }; };
  const painted = (node) => { for (let n = node; n && n.nodeType === 1; n = n.parentElement) { const c = rgb(getComputedStyle(n).backgroundColor); if (c && c.A > 0.5) return { c, who: (n.className?.toString?.() || '').split(' ').slice(0, 2).join('.') || n.tagName.toLowerCase() }; } const c = rgb(getComputedStyle(document.body).backgroundColor) ?? { R: 255, G: 255, B: 255, A: 1 }; return { c, who: 'body' }; };
  const lum = ({ R, G, B }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(R) + 0.7152 * f(G) + 0.0722 * f(B); };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const bg = painted(el);
  const vw = innerWidth, vh = innerHeight, d = 6;
  const points = [];
  for (const t of [0.25, 0.5, 0.75]) {
    points.push(['left', r.left - d, r.top + r.height * t], ['right', r.right + d, r.top + r.height * t], ['top', r.left + r.width * t, r.top - d], ['bottom', r.left + r.width * t, r.bottom + d]);
  }
  // What a surface floats over is a box: an inline run of text (a \`code\` span, a link, a mark) under its edge is read
  // through to the box that holds it. The least over every point, inline runs too, is kept beside it (\`toneRaw\`).
  // So is a button that stands clear of the surface (the one it opened from, its neighbour), or the menu a submenu opened
  // from: a gap of 1px at least, never touching or under the edge.
  const block = (n) => { while (n && n.nodeType === 1 && n.parentElement && getComputedStyle(n).display === 'inline') n = n.parentElement; return n; };
  const apart = (n) => { const b = (n.closest('.cxm') ?? n.closest('button'))?.getBoundingClientRect(); return !!b && (b.top >= r.bottom + 1 || b.bottom <= r.top - 1 || b.left >= r.right + 1 || b.right <= r.left - 1); };
  const hits = points.filter(([, x, y]) => x >= 0 && y >= 0 && x < vw && y < vh).map(([edge, x, y]) => { const under = document.elementsFromPoint(x, y).filter((n) => !el.contains(n)); const n = under[0]; return n ? { edge, n, past: under.find((u) => !apart(u)) ?? n } : null; }).filter(Boolean);
  const unders = hits.map(({ edge, past }) => ({ edge, ...painted(block(past)) }));
  const raws = hits.map(({ n }) => +ratio(bg.c, painted(n).c).toFixed(3));
  const steps = unders.map((u) => ({ edge: u.edge, who: u.who, ratio: +ratio(bg.c, u.c).toFixed(3) }));
  const least = steps.length ? steps.reduce((a, b) => (b.ratio < a.ratio ? b : a)) : null;
  const ROWS = '.ntp-o, .u-menu-i';
  const LIT = '.on, [data-highlighted]';
  const shownTiles = [...el.querySelectorAll('.ntp-lead:has(> .ltr), .oo-lead .pic.ltr')].filter((t) => t.getClientRects().length);
  // A place's tile and its lit row are tones of the text over what they stand on (translucent): each is laid over all
  // that is under it, down to the first opaque ground, on a canvas and read back.
  const cx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const drawn = (node) => {
    const layers = [];
    for (let n = node; n && n.nodeType === 1; n = n.parentElement) { const s = getComputedStyle(n).backgroundColor; layers.unshift(s); if ((rgb(s)?.A ?? 0) >= 1) break; }
    cx.clearRect(0, 0, 1, 1);
    for (const s of layers) { cx.fillStyle = s; cx.fillRect(0, 0, 1, 1); }
    const [R, G, B] = cx.getImageData(0, 0, 1, 1).data;
    return { R, G, B };
  };
  const tileOn = (t) => +ratio(drawn(t), drawn(t.parentElement)).toFixed(3);
  const tiles = shownTiles.filter((t) => !t.closest(LIT)).map(tileOn);
  const tilesOn = shownTiles.filter((t) => t.closest(LIT)).map(tileOn);
  // No lit row with a letter: the first one's row lit for the reading alone, and put back before anything is drawn.
  if (shownTiles.length && !tilesOn.length) {
    const t = shownTiles[0], row = t.closest(ROWS);
    if (row) {
      const mine = row.matches('.ntp-o'), was = [row.style.transition, t.style.transition];
      row.style.transition = t.style.transition = 'none';
      if (mine) row.classList.add('on'); else row.setAttribute('data-highlighted', '');
      tilesOn.push(tileOn(t));
      if (mine) row.classList.remove('on'); else row.removeAttribute('data-highlighted');
      getComputedStyle(t).backgroundColor;
      [row.style.transition, t.style.transition] = was;
    }
  }
  // Where a group's heading starts its words against where its rows start theirs (a search field is a box of its own: its
  // glass is inset for the pill's round end).
  const starts = (q) => [...el.querySelectorAll(q)].filter((e) => e.getClientRects().length).map((e) => e.getBoundingClientRect().left + parseFloat(getComputedStyle(e).paddingLeft));
  const rowsAt = starts(ROWS), headsAt = starts('.ntp-lbl, .oo-lbl, .oo-title, .u-menu-g, .u-menu-t');
  const insetOff = rowsAt.length && headsAt.length ? +Math.max(...headsAt.map((x) => Math.abs(x - rowsAt[0]))).toFixed(2) : null;
  // The board's menu: its rows painted as lit (on a finger's frame, none should be).
  const lit = [...el.querySelectorAll('.ab-mi')].filter((e) => { const c = rgb(getComputedStyle(e).backgroundColor); return c && c.A > 0.05; }).map((e) => e.textContent.trim());
  // Settings' pick list: its gap to the field, or over it to the field's name, and whether it covers any of that name.
  const pickRow = el.matches('.spk-p') ? [...document.querySelectorAll('form.stf.rch .stfr')].find((x) => x.querySelector('.spk')) : null;
  const pick = pickRow ? (() => {
    const fr = pickRow.querySelector('.spk').getBoundingClientRect(), nr = pickRow.querySelector('.kl').getBoundingClientRect(), side = el.getAttribute('data-side');
    const over = nr.bottom <= fr.top + 0.5 ? nr.top : fr.top;
    return { side, gap: +(side === 'top' ? over - r.bottom : r.top - fr.bottom).toFixed(2), coversName: r.left < nr.right && r.right > nr.left && r.top < nr.bottom && r.bottom > nr.top, field: Math.round(fr.top), options: el.querySelectorAll('.spk-o').length };
  })() : null;
  // The @ list: each shown mark's middle against its row's (the drawn figure, or the capsule standing in for it).
  const marks = [...el.querySelectorAll('.mni')].filter((r) => !r.hidden && r.getClientRects().length).map((row) => {
    const m = row.querySelector('.mnm');
    const inner = m && (m.querySelector('img.ab-pal.on') || m.querySelector('svg.ab-cap:not(.off)') || m.firstElementChild);
    if (!inner || !inner.getClientRects().length) return null;
    const a = inner.getBoundingClientRect(), b = row.getBoundingClientRect();
    return +Math.abs((a.top + a.height / 2) - (b.top + b.height / 2)).toFixed(2);
  }).filter((x) => x !== null);
  const dock = [...document.querySelectorAll('.u-dock')].find((d) => d.getClientRects().length && getComputedStyle(d).visibility !== 'hidden');
  const dr = dock?.getBoundingClientRect();
  return {
    cls: el.className.toString(),
    sheet: el.matches('.pksh, .u-menu-sheet, .u-mp-sheet, [data-presentation=sheet], .u-sheet, .u-sheet *, .ntp-sheet, .ntp-sheet *'),
    box: { x: r.left, y: r.top, w: r.width, h: r.height },
    border: [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth].map(parseFloat),
    borderColor: cs.borderTopColor,
    outline: cs.outlineStyle === 'none' ? 0 : parseFloat(cs.outlineWidth),
    shadow: cs.boxShadow,
    radius: cs.borderTopLeftRadius,
    bg: cs.backgroundColor,
    tone: least ? least.ratio : null,
    toneRaw: raws.length ? Math.min(...raws) : null,
    toneAt: least ? least.edge + ' over ' + least.who : null,
    under: steps,
    tiles: tiles.length ? Math.min(...tiles) : null,
    tilesOn: tilesOn.length ? Math.min(...tilesOn) : null,
    insetOff,
    lit,
    pick,
    marks: marks.length ? Math.max(...marks) : null,
    boxBar: Math.max(0, Math.round(el.offsetWidth - el.clientWidth - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth))),
    overDock: dr && r.bottom > dr.top + 0.5 && r.top < dr.bottom ? Math.round(r.bottom - dr.top) : 0,
    scrolls: el.scrollHeight > el.clientHeight + 1,
    height: Math.round(r.height),
    room: Math.round(vh),
  };
})()`;

/** A row inside the open surface (the first shown match past `skip`): its background, laid on the surface's, and its tone. */
const ROW = (sel, rowSel, skip = 0) => `(() => {
  const el = [...document.querySelectorAll(${J(sel)})].find((e) => e.getClientRects().length && e.getBoundingClientRect().height > 8);
  if (!el) return null;
  const rows = [...el.querySelectorAll(${J(rowSel)})].filter((e) => e.getClientRects().length && !e.disabled && e.getAttribute('aria-disabled') !== 'true');
  const row = rows[Math.min(${skip}, rows.length - 1)];
  if (!row) return null;
  const rgb = (c) => { const m = c.match(/[\\d.]+/g); if (!m) return null; const [R, G, B, A = 1] = m.map(Number), k = c.startsWith('color(srgb ') ? 255 : 1; return { R: R * k, G: G * k, B: B * k, A }; };
  const lum = ({ R, G, B }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(R) + 0.7152 * f(G) + 0.0722 * f(B); };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const s = rgb(getComputedStyle(el).backgroundColor), c = rgb(getComputedStyle(row).backgroundColor) ?? { R: 0, G: 0, B: 0, A: 0 };
  const on = { R: c.R * c.A + s.R * (1 - c.A), G: c.G * c.A + s.G * (1 - c.A), B: c.B * c.A + s.B * (1 - c.A) };
  const r = row.getBoundingClientRect();
  return { tone: +ratio(on, s).toFixed(3), bg: 'rgb(' + [on.R, on.G, on.B].map(Math.round).join(',') + ')', x: r.left + Math.min(r.width / 2, 60), y: r.top + r.height / 2 };
})()`;

async function capture(scene, f, mode, pass, sel, row = null) {
  await settle(500);
  const m = await app.run(MEASURE(sel));
  if (m && row) m.row = row;
  const key = `${scene}-${mode}`;
  const stem = `${scene}-${f.name}-${mode}-${pass}`;
  if (!m) {
    (pass === "after" ? audit.findings : audit.missing).push(`${stem}: ${sel} never shown`);
    return false;
  }
  const g = await app.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(OUT, "full", `${stem}.png`), Buffer.from(g.data, "base64"));
  const pad = f.width <= 600 ? 12 : 32;
  const x = Math.max(0, Math.floor(m.box.x - pad)), y = Math.max(0, Math.floor(m.box.y - pad));
  // A phone's pick list with its whole screen (its field, the field's name and the Dock); a submenu with its menu.
  const parent = scene === "context-sub" ? await app.run(`(() => { const r = document.querySelector('.cxm:not(.cxm-sub)').getBoundingClientRect(); return { x: r.left, y: r.top, r: r.right, b: r.bottom }; })()`) : null;
  const clip = scene.startsWith("settings-pick") && f.width <= 600
    ? { x: 0, y: 0, width: f.width, height: f.height, scale: 1 }
    : parent
      ? (() => { const l = Math.max(0, Math.floor(Math.min(parent.x, m.box.x) - pad)), t = Math.max(0, Math.floor(Math.min(parent.y, m.box.y) - pad)); return { x: l, y: t, width: Math.min(f.width - l, Math.ceil(Math.max(parent.r, m.box.x + m.box.w) + pad - l)), height: Math.min(f.height - t, Math.ceil(Math.max(parent.b, m.box.y + m.box.h) + pad - t)), scale: 1 }; })()
      : { x, y, width: Math.min(f.width - x, Math.ceil(m.box.w + 2 * pad)), height: Math.min(f.height - y, Math.ceil(m.box.h + 2 * pad)), scale: 1 };
  const c = await app.send("Page.captureScreenshot", { format: "png", clip });
  writeFileSync(join(OUT, "close", `${stem}.png`), Buffer.from(c.data, "base64"));
  if (!closes.has(key)) closes.set(key, {});
  (closes.get(key)[f.name] ??= {})[pass] = { file: `close/${stem}.png`, m };
  audit.shots.push({ scene, frame: f.name, mode, pass, file: `full/${stem}.png`, close: `close/${stem}.png`, measured: m });
  if (pass === "after") {
    const edge = m.sheet ? Math.max(m.border[0], m.border[1], m.border[3]) : Math.max(...m.border);
    if (edge >= 1) audit.findings.push(`${stem}: a ${edge}px border (${m.borderColor}) on ${m.cls}`);
    if (m.outline >= 1) audit.findings.push(`${stem}: a ${m.outline}px outline on ${m.cls}`);
    if (!m.sheet && (m.tone === null || m.tone < LEAST_TONE)) audit.findings.push(`${stem}: tone ${m.tone}:1 (${m.toneAt}) under ${LEAST_TONE}:1 on ${m.cls}`);
    if (m.sheet && m.shadow === "none" && (m.tone === null || m.tone < 1.05)) audit.findings.push(`${stem}: a sheet with no shadow and no tone (${m.tone}:1)`);
    if (m.tiles !== null && m.tiles < LEAST_TILE) audit.findings.push(`${stem}: letter tiles ${m.tiles}:1 on ${m.cls}, under ${LEAST_TILE}:1`);
    if (m.tilesOn !== null && m.tilesOn < LEAST_TILE) audit.findings.push(`${stem}: a letter tile ${m.tilesOn}:1 on its lit row, under ${LEAST_TILE}:1`);
    if (m.insetOff !== null && m.insetOff > MOST_INSET_OFF) audit.findings.push(`${stem}: a heading starts ${m.insetOff}px off its rows' words`);
    if (scene === "board-menu" && f.finger && m.lit.length) audit.findings.push(`${stem}: ${m.lit.join(", ")} lit as it opens, nothing pointing at it`);
    if (m.pick && Math.abs(m.pick.gap - 8) > 1.5) audit.findings.push(`${stem}: ${m.pick.gap}px off what it opened beside (${m.pick.side}), not 8`);
    if (m.pick?.coversName) audit.findings.push(`${stem}: it covers its own field's name`);
    if (scene === "settings-pick-short" && !(m.pick?.options >= SHORT_PROJECTS)) audit.findings.push(`${stem}: ${m.pick?.options} projects in the list, under ${SHORT_PROJECTS}`);
    if (m.marks !== null && m.marks > MOST_MARK_OFF) audit.findings.push(`${stem}: a mark ${m.marks}px off its row's middle`);
    if (scene === "mention" && m.boxBar > 0) audit.findings.push(`${stem}: the @ list's box scrolls itself (a ${m.boxBar}px scrollbar past its corners)`);
    if (scene.startsWith("settings-pick") && !m.sheet && m.overDock > 0) audit.findings.push(`${stem}: ${m.cls} runs ${m.overDock}px over the Dock`);
    if (m.row?.hover && m.row.hover.tone < LEAST_TONE) audit.findings.push(`${stem}: a hovered row ${m.row.hover.tone}:1 on the surface, under ${LEAST_TONE}:1`);
    if (m.row?.step !== undefined && m.row.step < LEAST_HOVER_STEP) audit.findings.push(`${stem}: hovering changes nothing (${m.row.step}:1 off its rest)`);
    if (scene === "thread-more" && f.name === "desk" && m.scrolls) audit.findings.push(`${stem}: Thread More scrolls at ${f.label} (${m.height}px of ${m.room})`);
  }
  console.log(`${stem}: border ${J(m.border)} outline ${m.outline} tone ${m.tone}:1 raw ${m.toneRaw}:1 (${m.toneAt}) shadow ${m.shadow === "none" ? "none" : "yes"} bg ${m.bg}${m.tiles !== null ? ` tiles ${m.tiles}:1` : ""}${m.tilesOn !== null ? ` tilesOn ${m.tilesOn}:1` : ""}${m.insetOff !== null ? ` insetOff ${m.insetOff}` : ""}${m.lit.length ? ` lit ${J(m.lit)}` : ""}${m.pick ? ` pick ${J(m.pick)}` : ""}${m.marks !== null ? ` marks ±${m.marks}px` : ""}${m.row ? ` row ${J(m.row)}` : ""}${m.overDock ? ` overDock ${m.overDock}` : ""}${scene === "mention" ? ` boxBar ${m.boxBar}` : ""}${scene === "thread-more" ? ` h ${m.height} scrolls ${m.scrolls}` : ""}`);
  return true;
}

/**
 * One scene: open it, (with a mouse) hover one of its rows (`row`: its selector, `skip` rows past the first; `step`:
 * also say how far the hover moved it off its rest), capture, then any scene drawn in the same open state (`also`:
 * `[name, sel]`), close it.
 */
async function scene(name, f, mode, pass, open, sel, { row = null, skip = 0, step = false, also = [] } = {}) {
  if (!SCENES.includes(name) || !inFrame(name, f)) return;
  const stem = `${name}-${f.name}-${mode}-${pass}`;
  try {
    const opened = await open();
    if (opened !== true) {
      (pass === "after" ? audit.findings : audit.missing).push(`${stem}: its opener stopped${typeof opened === "string" ? ` at ${opened}` : ""}`);
      return;
    }
    await app.until(shownExpr(sel), 8_000).catch(() => {});
    let measured = null;
    if (row && !f.finger) {
      await settle(300);
      const rest = await app.run(ROW(sel, row, skip));
      if (rest) {
        await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: rest.x, y: rest.y, button: "none", buttons: 0 });
        await settle(350);
        const hover = await app.run(ROW(sel, row, skip));
        measured = { rest: { tone: rest.tone, bg: rest.bg }, hover: hover ? { tone: hover.tone, bg: hover.bg } : null };
        if (step && hover) {
          const lum = (s) => { const [R, G, B] = s.match(/\d+/g).map(Number).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * R + 0.7152 * G + 0.0722 * B; };
          const [x, y] = [lum(rest.bg), lum(hover.bg)].sort((p, q) => q - p);
          measured.step = +((x + 0.05) / (y + 0.05)).toFixed(3);
        }
      } else audit.missing.push(`${stem}: no ${row} to hover`);
    }
    await capture(name, f, mode, pass, sel, measured);
    for (const [extra, extraSel] of also) {
      if (!SCENES.includes(extra) || !inFrame(extra, f)) continue;
      await app.until(shownExpr(extraSel), 5_000).catch(() => {});
      await capture(extra, f, mode, pass, extraSel);
    }
  } catch (e) {
    (pass === "after" ? audit.findings : audit.missing).push(`${stem}: ${e.message.slice(0, 200)}`);
  } finally {
    await app.run(`(window.__pillContextMenu?.close?.(), true)`).catch(() => {});
    await escape();
    await escape();
  }
}

async function typed(value) {
  await app.run(`(() => {
    const t = document.querySelector('#msg');
    if (!t) return false;
    t.focus();
    (t instanceof HTMLTextAreaElement ? Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, '') : (t.value = ''));
    t.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
    return true;
  })()`);
  await app.send("Input.insertText", { text: value });
  return true;
}
async function clearDraft() {
  await app.run(`(() => { const t = document.querySelector('#msg'); if (!t) return true; (t instanceof HTMLTextAreaElement ? Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, '') : (t.value = '')); t.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' })); t.blur(); return true; })()`);
}

/** Settings › General › GPU box's Who uses it sheet › Except, its list open. `at`: the page scrolled so the field starts there. */
async function pickScene(name, f, mode, pass, at = null) {
  if (!SCENES.includes(name) || !inFrame(name, f)) return;
  await frame(f, mode, "#/settings/general");
  await scene(name, f, mode, pass, async () => {
    const gpu = `[...document.querySelectorAll('.us-page .us-rows > li')].find((li) => li.querySelector('.us-row-n')?.textContent.trim() === 'GPU box')?.querySelector('button.us-row')`;
    if (!(await until(`!!${gpu}`, 20_000))) return "General's GPU box row";
    await app.run(`(${gpu}.scrollIntoView({ block: 'center' }), ${gpu}.click(), true)`);
    const trigger = 'form.stf.rch[aria-label="Who uses GPU box"] .spk-t';
    if (!(await until(`!!document.querySelector(${J(trigger)})`))) return "the Who uses GPU box sheet's Except";
    await settle(500);
    if (at !== null) {
      await app.run(`(() => { const f = document.querySelector(${J(trigger)}).closest('.spk'); for (let n = f.parentElement; n; n = n.parentElement) { const off = f.getBoundingClientRect().top - ${at}; if (Math.abs(off) < 1) break; if (n.scrollHeight > n.clientHeight + 1 && ['auto', 'scroll'].includes(getComputedStyle(n).overflowY)) n.scrollTop += off; } return true; })()`);
      await settle(400);
    }
    return (await press(trigger)) || "the Except trigger";
  }, ".spk-p.upop");
}

const MENU = `.upop[role=menu], .u-menu, dialog.u-sheet[open] .u-sheet-in`;
async function scenes(f, mode, pass) {
  const { project, thread, deliverable, boardProject } = world;
  // The thread's More, and the composer's @ picker.
  await frame(f, mode);
  await go(project, { kind: "thread", id: thread });
  await until(`!!document.querySelector('#th-title, .th')`);
  await scene("thread-more", f, mode, pass, () => press(`.th .thh [aria-label="More"], .th [aria-label="More"].ib`), MENU, { row: ".mi, .u-menu-i", skip: 1 });
  await scene("mention", f, mode, pass, async () => (await app.run(`!!document.querySelector('#msg')`)) && typed("Ask @"), ".mnp.upop");
  await clearDraft();
  // New discussion: Start in, and the composer's Where it runs.
  await go(project, { kind: "new" });
  await scene("start-in", f, mode, pass, () => press(".ntp-pill"), ".ntp-pop.upop, dialog.u-sheet[open] .u-sheet-in, .ntp-sheet");
  await scene("place-picker", f, mode, pass, () => press(".u-mp-place.pkc"), ".pkp.upop");
  // Outside a project the composer's model chip stands beside it: the kit's picker, one float tone in Light too.
  await go(null, { kind: "new" });
  await until(shownExpr(".fresh .comp .u-mp-chip"));
  await scene("model-picker", f, mode, pass, () => press(".fresh .comp .u-mp-chip"), ".u-mp", { row: ".u-mp-row", skip: 1 });
  // A Deliverable's More.
  if (deliverable) {
    await go(project, { kind: "deliverable", id: deliverable });
    await until(`!!document.querySelector('section.dlv .dlv-bar [aria-label=More]')`, 45_000);
    await settle(600);
    await scene("dlv-more", f, mode, pass, () => press("section.dlv:not([data-placement=inline]) .dlv-bar [aria-label=More], section.dlv .dlv-bar [aria-label=More]"), `.upop.dlv-menu[role=menu], .u-menu, dialog.u-sheet[open] .u-sheet-in`, { row: ".mi, .u-menu-i", skip: 1 });
  }
  // The spreadsheet's own menus: the menu bar's first, or the one button they fold into.
  if (deliverable && SCENES.includes("office-menu")) {
    await go(project, { kind: "deliverable", id: deliverable });
    const TRIGGER = "section.dlv .dlv-mb-t, section.dlv .dlv-mb-compact";
    await until(shownExpr(TRIGGER), 45_000);
    await settle(900);
    await scene("office-menu", f, mode, pass, async () => (await press(TRIGGER)) || "a spreadsheet menu", ".dlv-mb-pop.upop", { row: ".mi", skip: 1 });
  }
  // The board: an author's card, then a channel's Options (a narrow board keeps its tree behind its menu button).
  await go(boardProject, { kind: "board" });
  await until(`document.querySelectorAll('.s10m .ab-log .ab-row').length > 5`);
  await scene("board-card", f, mode, pass, async () => (await clickJs(".s10m .ab-log a.ab-who")) || "an author in the log", ".ab-card.upop[data-open], .ab-card.upop", { row: ".ab-btn.sec", step: true });
  await scene("board-menu", f, mode, pass, async () => {
    if (await app.run(`(() => { const t = document.querySelector('.s10m .ab-tree'); return !!t && getComputedStyle(t).visibility === 'hidden'; })()`)) {
      await clickJs(".s10m .ab-bar .ab-ib[aria-controls=ab-tree]");
      await until(`getComputedStyle(document.querySelector('.s10m .ab-tree')).visibility === 'visible'`, 5_000);
      await settle(400);
    }
    // A real press: a DOM click opens it as a key would, its first row drawn focused.
    return (await press('.s10m .ab-more[aria-label="Options for #dev/hub"], .s10m .ab-more')) || "a channel's Options";
  }, ".ab-menu.upop[data-open], .ab-menu.upop", { row: ".ab-mi", skip: 1 });
  // Settings › General › a resource's row: its Who uses it sheet, whose Except pick lists projects (`.spk-p`) over it.
  await pickScene("settings-pick", f, mode, pass);
  // Settings › General: a row's Help, opened by a hover (a mouse) or a tap (a finger).
  if (SCENES.includes("settings-tip")) {
    await frame(f, mode, "#/settings/general");
    await until(`[...document.querySelectorAll('.us-page .us-row-nb > .inf.us-help')].some((e) => e.getClientRects().length)`, 20_000);
    await settle(900);
    await scene("settings-tip", f, mode, pass, () => hoverOrTap(".us-page .us-row-nb > .inf.us-help"), ".us-tip.tipp");
    await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: 2, button: "none", buttons: 0 });
  }
  // Settings › General › Open on: the kit's own menu (a sheet on a phone).
  if (SCENES.includes("kit-menu")) {
    await frame(f, mode, "#/settings/general");
    await scene("kit-menu", f, mode, pass, async () => {
      if (!(await until(`!!document.querySelector('.oo-pill')`, 20_000))) return "Open on's pill";
      await app.run(`(document.querySelector('.oo-pill').scrollIntoView({ block: 'center' }), true)`);
      await settle(300);
      return (await press(".oo-pill")) || "Open on's pill";
    }, ".u-menu.oo-menu", { row: ".u-menu-i", skip: 1 });
  }
  // A thread row's context menu: a right click, or a held finger (which lifts the row's card over it too).
  if (SCENES.includes("context-menu") || SCENES.includes("context-preview")) {
    await frame(f, mode, `#/p/${project}/`);
    await scene("context-menu", f, mode, pass, async () => {
      const rowSel = ".col li.trw[data-row-id], li.trw[data-row-id]";
      if (!(await until(shownExpr(rowSel), 20_000))) return "a thread row";
      // A phone's sidebar holds the place it was left at for a second after it shows, against any scroll but a finger's
      // (shell/sidebarScroll.ts RESTORE_FOR_MS): a row scrolled up in that second slides back behind the Dock. Past it, the
      // row is brought to the middle of its list and left to settle.
      await sleep(1300);
      await app.run(`(() => { const el = [...document.querySelectorAll(${J(rowSel)})].find((e) => e.getClientRects().length); el?.scrollIntoView({ block: 'center' }); return !!el; })()`);
      await settle(400);
      const at = await centre(rowSel);
      if (!at) return "a thread row";
      if (f.finger) {
        await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: at.x, y: at.y, id: 1 }] });
        await sleep(560);
        await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      } else {
        await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
        await app.send("Input.dispatchMouseEvent", { type: "mousePressed", x: at.x, y: at.y, button: "right", buttons: 2, clickCount: 1 });
        await app.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: at.x, y: at.y, button: "right", buttons: 0, clickCount: 1 });
      }
      return (await until(`!!document.querySelector('.cxm[data-placed]')`, 5_000)) || `no menu (${await app.run(`window.__pillContextMenu?.why?.() ?? '?'`)})`;
    }, ".cxm[data-placed]:not(.cxm-sub)", { row: ".cxm-i", skip: 1, also: [["context-preview", ".cxm-pv[data-placed]"]] });
  }
  // Its Snooze submenu, beside it: the row under the mouse.
  if (SCENES.includes("context-sub") && inFrame("context-sub", f)) {
    await frame(f, mode, `#/p/${project}/`);
    await scene("context-sub", f, mode, pass, async () => {
      const rowSel = ".col li.trw[data-row-id], li.trw[data-row-id]";
      if (!(await until(shownExpr(rowSel), 20_000))) return "a thread row";
      await sleep(1300);
      const at = await centre(rowSel);
      for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, ...(type === "mouseMoved" ? {} : { button: "right", clickCount: 1 }) });
      if (!(await until(`!!document.querySelector('.cxm[data-placed] .cxm-i[data-id=snooze]')`, 5_000))) return "Snooze in the context menu";
      await settle(300);
      await hoverOrTap(".cxm .cxm-i[data-id=snooze]");
      return (await until(`!!document.querySelector('.cxm-sub[data-placed]')`, 5_000)) || "Snooze's submenu";
    }, ".cxm-sub[data-placed]");
  }
  // The search window over its veil (a phone's search is a page of its own).
  if (SCENES.includes("search") && inFrame("search", f)) {
    await frame(f, mode, `#/p/${project}/`);
    await scene("search", f, mode, pass, async () => {
      await app.run(`(window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true })), true)`);
      if (!(await until(`!!document.querySelector('.srw .pal input')`, 5_000))) await app.run(`(window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true })), true)`);
      return (await until(`!!document.querySelector('.srw .pal input')`, 5_000)) || "the search window";
    }, ".srw .pal");
  }
}

const GROUPS = [FRAMES.filter((f) => !f.finger), FRAMES.filter((f) => f.finger)].filter((g) => g.length);
for (const group of GROUPS) {
  const finger = group[0].finger;
  for (const pass of PASSES) {
    app = await openApp({ width: group[0].width, height: group[0].height, hover: !finger, scale: 2, chrome: finger ? FINGER : [], ...(pass === "before" ? { dist: BEFORE_DIST } : {}) });
    try {
      base = `http://127.0.0.1:${app.port}/`;
      const w = await seedShowcase(app.hub, { log: () => {} });
      // A resource, so General lists one whose row opens its Who uses it sheet (integrations-ui.test.mjs does the same).
      try {
        cmd(app.hub, "resource.add", { name: "GPU box", at_once: 2 });
      } catch (e) {
        audit.missing.push(`resource.add (${pass}): ${e.message.slice(0, 200)}`);
      }
      const files = Object.values(w.files ?? {});
      world = { project: w.project, thread: w.thread, deliverable: (w.files?.xlsx ?? files[0])?.deliverable ?? null, boardProject: app.world?.projects?.[0] ?? w.project };
      await app.until(`!!__pill.the().row('thread', ${J(w.thread)})`, 20_000).catch(() => {});
      for (const mode of MODES) for (const f of group) await scenes(f, mode, pass);
      if (SCENES.includes("settings-pick-short") && group.some((f) => f.name === "phone")) {
        for (const name of ["Harbour", "Lantern", "Meadow", "Quarry", "Saffron", "Tundra"]) cmd(app.hub, "project.create", { name });
        // Where the old cap let the list run over the Dock (#55050: a field from 213 to 274 down).
        for (const mode of MODES) await pickScene("settings-pick-short", SHORT, mode, pass, 255);
      }
      if (group === GROUPS[GROUPS.length - 1] && pass === PASSES[PASSES.length - 1]) await compareSheets();
    } finally {
      await app.close?.();
    }
  }
}

/** One sheet per scene and mode: a row per frame, its Before and After side by side, in plain words (no numbers: audit.json). */
async function compareSheets() {
  for (const [key, byFrame] of closes) {
    const dark = key.endsWith("-ink");
    const scene = key.replace(/-(ink|paper)$/, "");
    const cell = (p, label) => `<figure><figcaption>${label}</figcaption>${p ? `<img src="data:image/png;base64,${readFileSync(join(OUT, p.file)).toString("base64")}">` : `<div class="none">Not shown</div>`}</figure>`;
    const rows = DRAWN.filter((f) => byFrame[f.name])
      .map((f) => `<section><h2>${f.label}</h2><div class="pair">${BEFORE_DIST ? cell(byFrame[f.name].before, "Before") : ""}${cell(byFrame[f.name].after, "After")}</div></section>`)
      .join("");
    const html = `<!doctype html><meta charset="utf-8"><style>body{margin:0;padding:32px;background:${dark ? "#0b0c0e" : "#ffffff"};color:${dark ? "#e9e9ea" : "#1b1c1f"};font:500 14px/20px system-ui,sans-serif}h1{margin:0 0 8px;font:600 22px/28px system-ui,sans-serif}h2{margin:28px 0 12px;font:600 16px/22px system-ui,sans-serif}.pair{display:flex;gap:32px;align-items:flex-start}figure{margin:0;display:flex;flex-direction:column;gap:8px}img{display:block;align-self:flex-start;max-width:720px;height:auto;border-radius:8px}.none{width:240px;height:80px;display:grid;place-items:center;opacity:.5}figcaption{opacity:.7}</style><h1>${TITLES[scene]} · ${dark ? "Dark" : "Light"}</h1>${rows}`;
    await app.send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 900, deviceScaleFactor: 0, mobile: false });
    await app.send("Page.navigate", { url: "about:blank" });
    await sleep(200);
    const tree = await app.send("Page.getFrameTree", {});
    await app.send("Page.setDocumentContent", { frameId: tree.frameTree.frame.id, html });
    await app.run(`Promise.all([...document.images].map((i) => i.decode().catch(() => null))).then(() => true)`);
    const size = await app.run(`({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight })`);
    const g = await app.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: size.w, height: size.h, scale: 1 } });
    writeFileSync(join(OUT, `sheet-${key}.png`), Buffer.from(g.data, "base64"));
    console.log(`sheet-${key}.png`);
  }
}

const afters = audit.shots.filter((s) => s.pass === "after").length;
const wanted = MODES.length * SCENES.reduce((n, name) => n + DRAWN.filter((f) => inFrame(name, f)).length, 0);
if (!audit.shots.length) audit.findings.push("no shots at all");
if (afters < wanted) audit.findings.push(`${afters} after shots of ${wanted} wanted`);
writeFileSync(join(OUT, "audit.json"), J(audit, null, 2));
console.log(`\n${audit.shots.length} shots (${afters} after of ${wanted}); ${audit.missing.length} missing; ${audit.findings.length} findings`);
for (const m of audit.missing) console.log(`MISSING ${m}`);
for (const x of audit.findings) console.log(`FAIL ${x}`);
process.exit(audit.findings.length ? 1 : 0);
