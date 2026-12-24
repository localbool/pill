// Where a new thread starts, its picker in the real app (waves/active #54113; UI Quality Gate L2/L3): pictures for
// looking at by eye, and what they show checked. The demo hub's projects (Cobalt's picture, two glyphs, a letter) and
// more: a long-named one and enough others that the list scrolls.
//
//   Desktop 1440x900 (a mouse), tablet 834x1194 (a finger), phone 390x844 and 375x667 (a finger), the phone's installed
//   web app (a notch's 59px over it, a home indicator's 34 under it), Ink (dark) and Paper (light):
//     1  New discussion in the long-named project: its title and the pill beside it, on one line
//     1b the pill under the mouse (desktop)
//     2  the list open there: Home, then the projects, one tile for every mark, the names on one line, the tick in sight
//     3  the list at its foot
//     4  a search that leaves Home out: the group's name right under the field
//     5  the same picker from Home (New thread)
//     6  right to left: the pill's insets mirrored
//     7  a search that finds nothing: "No match" on the marks' own edge (the phone's under the sheet's title), 7b right
//        to left
//     8  the list opened on a project far down it: its row in sight
//     14 the focus as the list opens (every element it was on is kept): a finger's tap leaves it on the list's frame,
//        never on the search (no keyboard slides up), no ring; the arrows, Enter and Escape work there; a tap on the
//        search takes it. A mouse's click and Cmd+J (14b on a touch screen) put it on the search
//   Checked too: the pill's and the list's figures are the Inbox's scope picker's own (one drawing for both); a mouse
//   over a row half in sight never scrolls the list, an arrow does; words typed with the list scrolled down bring the
//   first row back in sight; the search's own insets by pointer; a finger's pick leaves no ring and no hover tone on the pill, and the focus after a pick is
//   on the composer (a mouse) or the new pill (a finger), from a project to another, to Home and back; a name's figures are one width in both pickers.
//
// CHROME=... node test/new-target-shots.mjs <folder>
//   SHOT_JPEG=1 also keeps a small JPEG of each (SHOT_JPEG_Q its quality, 60). SHOT_DEVICES (phone,phone-375,pwa,tablet,
//   desktop) and SHOT_MODES (dark,light) take a part of the set. Exits 1 when a check fails; every check and what was
//   measured is kept in `notes.json`.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, rows } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/new-target");
mkdirSync(out, { recursive: true });
const JPEG = process.env.SHOT_JPEG === "1";
const JPEG_Q = Number(process.env.SHOT_JPEG_Q ?? 60);
const only = (v) => (v ? new Set(v.split(",").map((x) => x.trim()).filter(Boolean)) : null);
const ONLY_DEVICES = only(process.env.SHOT_DEVICES);
const ONLY_MODES = only(process.env.SHOT_MODES);
const checks = [];
const measured = {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (name, ok, detail) => {
  checks.push({ name, ok: !!ok, ...(ok ? {} : { detail }) });
  if (!ok) console.error(`FAIL ${name}: ${J(detail)}`);
};

const LONG = "Quarterly Infrastructure Migration and Vendor Consolidation";
const OTHERS = ["Atlas Launch", "Beacon", "Nap Room", "Quiet Corner", "Customer Research", "Design Review", "Hiring Plan", "Invoice Cleanup", "Office Move", "Partner Portal", "Release Notes", "Support Rota", "Travel Desk", "Winter Campaign"];

const DEVICES = [
  { name: "desktop", size: { width: 1440, height: 900, deviceScaleFactor: 0, mobile: false } },
  { name: "tablet", size: { width: 834, height: 1194, deviceScaleFactor: 0, mobile: false }, touch: true },
  { name: "phone", size: { width: 390, height: 844, deviceScaleFactor: 0, mobile: true }, touch: true, phone: true },
  { name: "phone-375", size: { width: 375, height: 667, deviceScaleFactor: 0, mobile: true }, touch: true, phone: true },
  { name: "pwa", size: { width: 390, height: 844, deviceScaleFactor: 0, mobile: true }, touch: true, phone: true, installed: true },
];

/** In the page: colours as painted. `paint(...cs)` lays each over the last; `ratio` is the contrast between two. */
const COLOURS = `
  const cx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const paint = (...cs) => { cx.clearRect(0, 0, 1, 1); for (const c of cs) { cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); } return [...cx.getImageData(0, 0, 1, 1).data].slice(0, 3); };
  const chain = (e) => { const cs = []; for (let n = e; n; n = n.parentElement) cs.unshift(getComputedStyle(n).backgroundColor); return cs; };
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return Math.round(((x + 0.05) / (y + 0.05)) * 1000) / 1000; };
  const tone = (e) => ratio(paint(...chain(e)), paint(...chain(e.parentElement)));
  const x1 = (v) => Math.round(v * 10) / 10;`;

/** The head: the title and the pill, as drawn. */
const HEAD = `(() => {${COLOURS}
  const head = document.querySelector('.th.fresh > .thh'), h1 = head?.querySelector('h1'), pill = head?.querySelector('.ntp-pill');
  if (!pill) return null;
  const b = (e) => e.getBoundingClientRect(), cs = getComputedStyle(pill), pn = pill.querySelector('.ntp-pn'), p = b(pill), t = b(h1);
  return { title: h1.textContent, text: pn.textContent, cut: pn.scrollWidth > pn.clientWidth + 1, box: { l: x1(p.left), r: x1(p.right), t: x1(p.top), b: x1(p.bottom) }, h: x1(p.height), painted: pill.clientHeight, clip: cs.backgroundClip, gap: x1(p.left - t.right), mids: Math.abs((p.top + p.bottom) / 2 - (t.top + t.bottom) / 2), shadow: cs.boxShadow, edge: cs.borderTopColor === 'rgba(0, 0, 0, 0)' || cs.borderTopWidth === '0px',
    radius: parseFloat(cs.borderTopLeftRadius), fill: paint(...chain(pill)).join(), tone: tone(pill), start: cs.paddingInlineStart, end: cs.paddingInlineEnd, left: cs.paddingLeft, right: cs.paddingRight, dir: cs.direction, over: document.scrollingElement.scrollWidth - innerWidth, w: innerWidth };
})()`;

/** The list: each row's parts, its scroller, its frame. */
const LIST = `(() => {${COLOURS}
  const root = [...document.querySelectorAll('.ntp')].find((e) => e.getClientRects().length);
  if (!root) return null;
  const l = root.querySelector('.ntp-l'), sheet = root.closest('.u-sheet'), frame = sheet ?? root, fb = frame.getBoundingClientRect(), lb = l.getBoundingClientRect();
  const row = (o) => {
    const at = (q) => o.querySelector(q)?.getBoundingClientRect(), lead = o.querySelector('.ntp-lead'), ltr = lead.querySelector('.ltr'), b = o.getBoundingClientRect(), n = o.querySelector('.ntp-n');
    return { id: o.dataset.place, t: x1(b.top), l: x1(b.left), name: n.textContent, kind: lead.querySelector('img') ? 'picture' : ltr ? 'letter' : 'glyph', on: o.classList.contains('on'), cur: o.classList.contains('cur'), h: x1(b.height), lead: x1(at('.ntp-lead').left), leadR: x1(at('.ntp-lead').right), nameL: x1(at('.ntp-n').left), nameR: x1(at('.ntp-n').right), nameCut: n.scrollWidth > n.clientWidth + 1, tickR: at('.ntp-c') ? x1(at('.ntp-c').right) : null,
      tile: lead.querySelector('img') ? null : tone(lead), covered: ltr ? getComputedStyle(ltr).backgroundColor !== 'rgba(0, 0, 0, 0)' : false, onTone: o.classList.contains('on') ? tone(o) : null, rowR: x1(b.right) };
  };
  const lbl = l.querySelector('.ntp-lbl'), field = root.querySelector('.ntp-s'), key = root.querySelector('.u-kbd > span'), fs = getComputedStyle(frame), ls = lbl && getComputedStyle(lbl);
  return { sheet: !!sheet, frame: { border: fs.borderTopWidth, radius: parseFloat(fs.borderTopLeftRadius), box: [fb.left, fb.top, fb.right, fb.bottom].map(x1), inView: fb.left >= 0 && fb.top >= 0 && fb.right <= innerWidth + 0.5 && fb.bottom <= innerHeight + 0.5 }, fade: getComputedStyle(l).maskImage, field: { ...((b) => ({ l: x1(b.left), r: x1(b.right), b: x1(b.bottom) }))(field.getBoundingClientRect()), h: field.clientHeight, radius: parseFloat(getComputedStyle(field).borderTopLeftRadius), tone: tone(field), ...((c) => ({ dir: c.direction, start: c.paddingInlineStart, end: c.paddingInlineEnd, left: c.paddingLeft, right: c.paddingRight }))(getComputedStyle(field)) }, key: key && key.getClientRects().length ? tone(key) : null,
    label: lbl ? { rule: ls.borderTopWidth, pad: parseFloat(ls.paddingTop), under: x1(lbl.getBoundingClientRect().top - field.getBoundingClientRect().bottom), ...((r) => (r.selectNodeContents(lbl), ((b) => ({ l: x1(b.left), r: x1(b.right) }))(r.getBoundingClientRect())))(document.createRange()) } : null, sideways: l.scrollWidth - l.clientWidth, list: { t: x1(lb.top), b: x1(lb.bottom), r: x1(lb.right), top: l.scrollTop, scrolls: l.scrollHeight > l.clientHeight + 1 }, rows: [...l.querySelectorAll('.ntp-o')].map(row), vh: innerHeight };
})()`;

/** The words a search with no answer leaves, as drawn, by the edges they are read against: the field's, the title's, the
    frame's. `start` is from the frame's own start side, so one number holds in either direction. */
const NONE = `(() => {
  const x1 = (v) => Math.round(v * 10) / 10;
  const root = [...document.querySelectorAll('.ntp')].find((e) => e.getClientRects().length), none = root?.querySelector('.ntp-none');
  if (!none) return null;
  const words = (e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect(); };
  const sheet = root.closest('.u-sheet'), frame = (sheet ?? root).getBoundingClientRect(), rtl = getComputedStyle(root).direction === 'rtl';
  const start = (b) => x1(rtl ? frame.right - b.right : b.left - frame.left);
  const w = words(none), f = root.querySelector('.ntp-s').getBoundingClientRect(), cs = getComputedStyle(none), title = sheet?.querySelector('.u-sheet-h > h2');
  return { text: none.textContent, rtl, start: start(w), field: start(f), title: title ? start(words(title)) : null, under: x1(w.top - f.bottom), foot: x1(frame.bottom - w.bottom), size: cs.fontSize, shown: w.width > 0 && w.bottom <= innerHeight };
})()`;

/** What the pill and the list are drawn with, for the Inbox's picker and this one side by side. */
const DRAWN = `(() => {
  const root = [...document.querySelectorAll('.ntp')].find((e) => e.getClientRects().length), pill = document.querySelector('.main.akn .isp-pill, .th.fresh .ntp-pill');
  const take = (e, keys) => { const cs = getComputedStyle(e); return Object.fromEntries(keys.map((k) => [k, cs[k]])); };
  const BOX = ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'columnGap', 'borderTopWidth', 'borderTopLeftRadius', 'boxShadow', 'backgroundColor', 'color'];
  // Its size and face; the figures' width is asked of the names themselves (its "names").
  const FONT = ['fontSize', 'fontWeight', 'lineHeight', 'fontFamily'];
  const l = root.querySelector('.ntp-l'), o = [...l.querySelectorAll('.ntp-o:not(.on):not(.cur)')].find((x) => x.querySelector('.ltr')), lead = o.querySelector('.ntp-lead');
  const frame = root.closest('.u-sheet') ?? root;
  return { pill: take(pill, [...BOX, 'height', 'maxWidth', ...FONT]), pillLead: take(pill.querySelector('.ntp-lead'), ['width', 'height', 'borderTopLeftRadius', 'backgroundColor']), frame: take(frame, [...BOX.filter((k) => k !== 'columnGap'), 'width']), field: take(root.querySelector('.ntp-s'), [...BOX, 'height']), list: take(l, ['marginTop', 'marginRight', 'marginBottom', 'marginLeft', 'paddingLeft', 'paddingRight', 'paddingBottom', 'rowGap', 'maxHeight']), label: take(l.querySelector('.ntp-g:not(:first-child) > .ntp-lbl'), [...BOX.filter((k) => k !== 'columnGap'), ...FONT]), row: take(o, [...BOX, 'height', ...FONT]), lead: take(lead, ['width', 'height', 'borderTopLeftRadius', 'backgroundColor', 'color']), names: { pill: getComputedStyle(pill.querySelector('.ntp-pn')).fontVariantNumeric, row: getComputedStyle(o.querySelector('.ntp-n')).fontVariantNumeric } };
})()`;

const app = await openApp({ width: 1440, height: 900, hover: true });
const step = async (what, fn) => {
  try {
    return await fn();
  } catch (e) {
    check(what, false, String(e.message ?? e).slice(0, 300));
    return null;
  }
};
const shot = async (name) => {
  await sleep(400);
  await app.shot(join(out, `${name}.png`));
  if (!JPEG) return;
  const v = await app.run(`({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio })`);
  const g = await app.send("Page.captureScreenshot", { format: "jpeg", quality: JPEG_Q, clip: { x: 0, y: 0, width: v.w, height: v.h, scale: (v.w <= 600 ? 1.5 : 1) / v.dpr } });
  writeFileSync(join(out, `${name}.jpg`), Buffer.from(g.data, "base64"));
};
const go = async (project, kind = "new") => {
  await app.run(`(window.__pill.go({ project: ${J(project)}, screen: { kind: ${J(kind)} } }), true)`);
  await app.until(`((p) => !!p && p.getClientRects().length > 0)(document.querySelector(${J(kind === "new" ? ".th.fresh .ntp-pill" : ".main.akn .isp-pill")}))`, 15_000);
  await sleep(500);
};
const centre = (sel) => app.run(`((e) => { const b = e.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })(document.querySelector(${J(sel)}))`);
const mouse = (p) => app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y });
const tap = async (sel) => {
  const p = await centre(sel);
  await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: p.x, y: p.y, id: 1 }] });
  await sleep(50);
  await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
};
const key = async (k, code, vk) => {
  for (const type of ["keyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: k, code, windowsVirtualKeyCode: vk });
  await sleep(150);
};
const SHOWN = `[...document.querySelectorAll('.ntp .ntp-l .ntp-o')].some((e) => e.getClientRects().length)`;
const open = async (sel = ".th.fresh .ntp-pill") => {
  await app.run(`(document.querySelector(${J(sel)}).click(), true)`);
  await app.until(SHOWN, 10_000);
  await sleep(450);
};
const close = async () => {
  await app.run(`(document.querySelector('.ntp .ntp-s input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), true)`);
  await app.until(`!document.querySelector('.ntp .ntp-l')`, 10_000);
  await sleep(250);
};
const type = async (words) => {
  await app.run(`((i) => { i.value = ${J(words)}; i.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })(document.querySelector('.ntp .ntp-s input'))`);
  await sleep(300);
};
/** Words no project has. */
const NOTHING = "zzz";
/** "No match" on the marks' own edge (`mark` px from the frame's start), which on the phone is the sheet's title's. */
const noneOk = (tag, n, mark) => {
  check(`${tag}: "No match" where the marks stood, 8px or more inside the frame`, n?.shown && Math.abs(n.start - mark) <= 0.6 && n.start >= 8, { none: n, mark });
  if (n?.title != null) check(`${tag}: "No match" under the sheet's title`, Math.abs(n.start - n.title) <= 0.6 && Math.abs(n.start - 16) <= 0.6, n);
  check(`${tag}: "No match" clear of the field over it and of the frame's foot`, n?.under >= 8 && n.under <= 24 && n.foot >= 8, n);
};
/** The row in force as the list opens: whether it is whole in the scroller, under the 8px its rows fade in at the top,
    how far from the window's foot, and whether it had to be scrolled to. */
const SEEN = `((l) => { const o = l.querySelector('.ntp-o.on'), r = o.getBoundingClientRect(), b = l.getBoundingClientRect(); return { on: o.dataset.place, cur: o.classList.contains('cur'), words: document.querySelector('.ntp .ntp-s input').value, top: l.scrollTop, below: r.bottom - b.top + l.scrollTop > l.clientHeight, whole: r.top >= b.top + 7.5 && r.bottom <= b.bottom + 0.5, clear: Math.round((innerHeight - r.bottom) * 10) / 10 }; })(document.querySelector('.ntp .ntp-l'))`;
const near = (v, by = 0.6) => v.length > 0 && Math.max(...v) - Math.min(...v) <= by;

/** Where the focus is with the list open, every element it was on since `watchFocus`, and what the frame and Close draw round them. */
const FOCUS = `(() => {
  const field = document.querySelector('.ntp .ntp-s input'), frame = document.querySelector('.ntp.ntp-pop, .ntp-sheet'), at = document.activeElement;
  const ring = (e) => { const cs = getComputedStyle(e); return { outline: cs.outlineStyle === 'none' ? '0px' : cs.outlineWidth, border: cs.borderTopWidth, shadow: cs.boxShadow }; };
  const on = document.querySelector('.ntp .ntp-o.on'), l = document.querySelector('.ntp .ntp-l').getBoundingClientRect(), r = on.getBoundingClientRect();
  return { field: at === field, frame: at === frame, at: at?.className?.toString().slice(0, 60) || at?.tagName, fieldEver: (window.__focused ?? []).includes(field), frameRing: ring(frame), closeRing: frame.querySelector('.u-sheet-x') ? ring(frame.querySelector('.u-sheet-x')) : null, i: Number(on.dataset.i), n: document.querySelectorAll('.ntp .ntp-o').length, cur: on.classList.contains('cur'), whole: r.top >= l.top - 0.5 && r.bottom <= l.bottom + 0.5 };
})()`;
const watchFocus = () => app.run(`(window.__watching ??= (document.addEventListener('focusin', (e) => window.__focused.push(e.target), true), true), window.__focused = [], true)`);
const press = async (k, code, vk, modifiers = 0) => {
  for (const type of ["keyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: k, code, windowsVirtualKeyCode: vk, modifiers });
  await sleep(200);
};
/** Pressed as the device presses: a finger's tap, a mouse's click. */
const pressOn = async (sel, touch) => {
  const p = await app.run(`((e) => { const b = e.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })(document.querySelector(${J(sel)}))`);
  if (touch) {
    await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: p.x, y: p.y, id: 1 }] });
    await sleep(50);
    await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } else for (const type of ["mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x: p.x, y: p.y, button: "left", clickCount: 1 });
};
/** The focus as the list opens: a finger's leaves the search alone (no keyboard slides up), a mouse's and Cmd+J's take it. */
const focusOk = async (tag, touch, picture) => {
  const PILL = ".th.fresh .ntp-pill", GONE = `!document.querySelector('.ntp .ntp-l')`;
  const opened = async (how) => {
    await watchFocus();
    await how();
    await app.until(`!!document.querySelector('.ntp .ntp-l .ntp-o')`, 10_000);
    await sleep(500);
    return app.run(FOCUS);
  };
  const byPress = () => opened(() => pressOn(PILL, touch));
  const byKey = () => opened(() => press("j", "KeyJ", 74, 4));
  const shut = async (how) => {
    await how();
    await app.until(GONE, 10_000);
    await sleep(300);
  };
  const escape = () => shut(() => press("Escape", "Escape", 27));
  const flat = (r) => r === null || r.outline === "0px";
  /** One arrow, one row: a key is never taken twice. */
  const walks = async (what) => {
    const from = await app.run(FOCUS);
    await press("ArrowDown", "ArrowDown", 40);
    const down = await app.run(FOCUS);
    await press("ArrowUp", "ArrowUp", 38);
    const up = await app.run(FOCUS);
    check(`${tag}: ${what}: an arrow moves one row, and back`, down.i === (from.i + 1) % from.n && up.i === from.i && down.whole, { from, down, up });
  };

  const first = await byPress();
  await picture(`${tag}-14-opened-by-${touch ? "tap" : "click"}`, { focus: first });
  check(`${tag}: ${touch ? "tapped" : "clicked"} open: the row in force lit and in sight`, first.cur && first.whole, first);
  if (touch) {
    check(`${tag}: tapped open: the search never has the focus, the frame does`, !first.field && !first.fieldEver && first.frame, first);
    check(`${tag}: tapped open: no ring on the frame or Close`, flat(first.frameRing) && flat(first.closeRing), first);
    await walks("from the frame");
    await pressOn(".ntp .ntp-s input", true);
    await sleep(300);
    const typed = await app.run(FOCUS);
    check(`${tag}: a tap on the search gives it the focus, the frame drawn as before`, typed.field && J(typed.frameRing) === J(first.frameRing), { first, typed });
    await walks("from the search");
    await app.send("Input.insertText", { text: "atl" });
    await sleep(300);
    const found = await app.run(`[...document.querySelectorAll('.ntp .ntp-o')].map((o) => o.querySelector('.ntp-n').textContent)`);
    check(`${tag}: what is typed there filters the list`, J(found) === J(["Atlas Launch"]), found);
    await escape();
    await byPress();
    await escape();
    check(`${tag}: Escape closes it from the frame`, true);
  } else {
    check(`${tag}: clicked open: the search has the focus`, first.field, first);
    await walks("from the search");
    await escape();
  }

  const keyed = await byKey();
  check(`${tag}: Cmd+J opens it with the focus on the search`, keyed.field, keyed);
  if (touch) await picture(`${tag}-14b-opened-by-key`, { focus: keyed });
  await shut(() => press("j", "KeyJ", 74, 4));
  const after = await byPress();
  check(`${tag}: ${touch ? "tapped" : "clicked"} open after Cmd+J: that opening's own rule again`, touch ? !after.fieldEver && after.frame : after.field, after);
  if (touch) await shut(() => press("j", "KeyJ", 74, 4));
  else await escape();
  check(`${tag}: Cmd+J closes it from the frame`, true);

  // The mouse off the pill again, so what is measured next is at rest.
  if (!touch) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 880 });
  // Enter on the frame picks the row the arrows are on.
  if (touch) {
    await byPress();
    await press("ArrowDown", "ArrowDown", 40);
    const to = await app.run(`((o) => ({ id: o.dataset.place, name: o.querySelector('.ntp-n').textContent }))(document.querySelector('.ntp .ntp-o.on'))`);
    await press("Enter", "Enter", 13);
    await app.until(`${GONE} && document.querySelector(${J(PILL + " .ntp-pn")})?.textContent === ${J(to.name)}`, 10_000);
    await app.until(`document.activeElement === document.querySelector(${J(PILL)})`, 5_000);
    check(`${tag}: Enter from the frame picks the lit row, the focus on the new pill`, true);
  }
};

try {
  const project = (name) => {
    cmd(app.hub, "project.create", { name });
    return rows(app.hub, "project").find((p) => p.name === name).id;
  };
  const long = project(LONG);
  const others = Object.fromEntries(OTHERS.map((n) => [n, project(n)]));
  // The list keeps the projects' own order: this one is far under its foot, with more below it (the last would be in
  // sight, clear of a home indicator, by the list's end alone).
  const far = others["Release Notes"];
  const total = rows(app.hub, "project").filter((p) => p.state !== "archived").length;

  for (const d of DEVICES) {
    if (ONLY_DEVICES && !ONLY_DEVICES.has(d.name)) continue;
    await app.send("Emulation.setDeviceMetricsOverride", d.size);
    await app.send("Emulation.setTouchEmulationEnabled", d.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    await app.send("Emulation.setScrollbarsHidden", { hidden: !!d.touch });
    for (const [mode, theme] of [["ink", "dark"], ["paper", "light"]]) {
      if (ONLY_MODES && !ONLY_MODES.has(theme)) continue;
      const tag = `${d.name}-${theme}`;
      await app.send("Emulation.setSafeAreaInsetsOverride", { insets: d.installed ? { top: 59, topMax: 59, bottom: 34, bottomMax: 34 } : {} });
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
      const finger = [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }];
      await app.send("Emulation.setEmulatedMedia", { features: d.touch ? [...(d.installed ? [{ name: "display-mode", value: "standalone" }] : []), ...finger] : [] });
      if (!d.touch) await mouse({ x: 5, y: 880 });

      await step(`${tag}: the head and the list`, async () => {
        // The Inbox's picker first: what this one is drawn with is held to it.
        await go(null, "needs");
        await open(".main.akn .isp-pill");
        const inbox = await app.run(DRAWN);
        await type(NOTHING);
        const inboxNone = await app.run(NONE);
        await close();

        await go(long);
        const h = await app.run(HEAD);
        measured[`${tag}-1`] = h;
        await shot(`${tag}-1-new-discussion`);
        // Centred in its pane the page's title stands 12px off (design/new-start.css); in the phone's bar, 8.
        const gap = d.phone ? 8 : 12;
        check(`${tag}: the title and the pill on one line, ${gap}px apart`, h.mids <= 1.5 && Math.abs(h.gap - gap) <= 1, h);
        check(`${tag}: the pill a capsule, no outline, no shadow`, h.radius >= h.painted / 2 - 0.5 && h.edge && h.shadow === "none", h);
        check(`${tag}: the pill seen on the ground (1.08:1 or more)`, h.tone >= 1.08, h.tone);
        check(`${tag}: the pill inside the window, 8px or more from its edge, no sideways scroll`, h.w - h.box.r >= 8 && h.over <= 0, h);
        if (d.phone) check(`${tag}: the pill 44px to the finger, 36 painted`, h.h === 44 && h.painted === 36, h);
        if (d.phone) check(`${tag}: the pill's fill stops at those 36 (background-clip: padding-box)`, h.clip === "padding-box", h.clip);
        else if (d.touch) check(`${tag}: the pill 44px`, h.h === 44 && h.painted === 44, h);
        if (d.phone) check(`${tag}: the long name cut in the pill`, h.cut && h.text === LONG, h);
        if (d.installed) check(`${tag}: the pill under the notch`, h.box.t >= 59, h.box);

        if (!d.touch) {
          await mouse(await centre(".th.fresh .ntp-pill"));
          await sleep(300);
          const over = await app.run(HEAD);
          await shot(`${tag}-1b-pill-hover`);
          check(`${tag}: under the mouse the pill goes a tone further from the ground`, over.tone > h.tone + 0.05, { rest: h.tone, hover: over.tone });
          await mouse({ x: 5, y: 880 });
          await sleep(300);
        }

        await open();
        const lit = await app.run(HEAD);
        check(`${tag}: open, the pill goes a tone further from the ground`, lit.tone > h.tone + 0.05, { rest: h.tone, open: lit.tone });
        const l = await app.run(LIST);
        measured[`${tag}-2`] = l;
        const cur = l.rows.find((r) => r.cur);
        check(`${tag}: Home, then every project`, l.rows.length === total + 1 && l.rows[0].name === "Home" && l.rows[0].id === "", { n: l.rows.length, total });
        check(`${tag}: the place in force ticked, under the keyboard, in sight`, cur?.id === long && cur.on && cur.tickR !== null, cur);
        check(`${tag}: ${d.phone ? "a sheet" : "a popover"}, in the window`, l.sheet === !!d.phone && l.frame.inView, l.frame);
        check(`${tag}: no outline, soft corners, the search a pill`, l.frame.border === "0px" && l.frame.radius >= 16 && l.field.radius >= l.field.h / 2 - 0.5, { frame: l.frame, field: l.field });
        check(`${tag}: the search's insets ${d.touch ? "16px at both ends (a finger)" : "12px, then 8px (a mouse)"}`, l.field.dir === "ltr" && l.field.left === (d.touch ? "16px" : "12px") && l.field.right === (d.touch ? "16px" : "8px"), l.field);
        check(`${tag}: the group's name over its marks`, Math.abs(l.label.l - l.rows[0].lead) <= 1, { label: l.label, mark: l.rows[0].lead });
        check(`${tag}: no rule over the group's name`, l.label.rule === "0px", l.label);
        check(`${tag}: a letter, a glyph and a picture among the marks`, ["letter", "glyph", "picture"].every((k) => l.rows.some((r) => r.kind === k)), l.rows.map((r) => r.kind));
        check(`${tag}: the marks in one column, the names in another`, near(l.rows.map((r) => r.lead)) && near(l.rows.map((r) => r.nameL)), l.rows.map((r) => [r.lead, r.nameL]));
        check(`${tag}: every mark's tile seen (1.15:1 or more), a letter's own ground never over it`, l.rows.every((r) => (r.tile === null || r.tile >= 1.15) && !r.covered), l.rows.map((r) => [r.name, r.tile, r.covered]));
        check(`${tag}: the row under the keyboard seen (1.08:1 or more)`, l.rows.filter((r) => r.on).length === 1 && l.rows.every((r) => !r.on || r.onTone >= 1.08), l.rows.filter((r) => r.on));
        check(`${tag}: the long name cut in its row, its tick inside, no sideways scroll`, cur.nameCut && cur.nameR <= cur.tickR && cur.tickR <= cur.rowR && cur.rowR <= l.list.r && l.sideways <= 0, { cur, list: l.list, sideways: l.sideways });
        check(`${tag}: the shortcut said under a mouse alone, its caps seen on the field (1.08:1 or more)`, d.touch ? l.key === null : l.key >= 1.08, l.key);
        if (d.touch) check(`${tag}: rows a finger's (44px+)`, l.rows.every((r) => r.h >= 44), l.rows.map((r) => r.h));
        check(`${tag}: the list scrolls`, l.list.scrolls, l.list);
        // The highlighted row under the search at both ends, a mouse's scroll bar beside it or not; the sheet's reaches
        // the same 10px past it at each.
        const ends = { start: cur.l - l.field.l, end: l.field.r - cur.rowR };
        check(`${tag}: the lit row even with the search at both ends`, d.phone ? Math.abs(ends.start + 10) <= 0.6 && Math.abs(ends.end + 10) <= 0.6 : Math.abs(ends.start) <= 0.6 && ends.end >= -0.6 && ends.end <= (d.touch ? 0.6 : 3), ends);
        check(`${tag}: rows slip away under the search, never cut short of it`, l.list.t === l.field.b && /gradient/.test(l.fade), { list: l.list, field: l.field, fade: l.fade });
        // One drawing for both pickers.
        const drawn = await app.run(DRAWN);
        measured[`${tag}-drawn`] = { inbox, drawn };
        // An open pill's own tone aside (both open here), every figure is the Inbox's.
        check(`${tag}: a name's figures one width, in the pill and the list, as on the Inbox's page`, Object.values(drawn.names).every((v) => v === "tabular-nums"), drawn.names);
        for (const part of Object.keys(inbox)) check(`${tag}: ${part} drawn as the Inbox's`, J(drawn[part]) === J(inbox[part]), { inbox: inbox[part], here: drawn[part] });
        await shot(`${tag}-2-list`);

        if (!d.touch) {
          // A row cut by the list's foot: the mouse over it lights it and moves nothing; the arrow after brings one in sight.
          const cutRow = await app.run(`((l) => { l.scrollTop = 20; const b = l.getBoundingClientRect(); const o = [...l.querySelectorAll('.ntp-o')].find((o) => { const r = o.getBoundingClientRect(); return r.top < b.bottom - 4 && r.bottom > b.bottom + 4; }); if (!o) return null; const r = o.getBoundingClientRect(); return { i: Number(o.dataset.i), top: l.scrollTop, x: r.left + 60, y: (r.top + b.bottom) / 2 }; })(document.querySelector('.ntp .ntp-l'))`);
          check(`${tag}: a row half in sight to hover`, cutRow, cutRow);
          if (cutRow) {
            await mouse({ x: cutRow.x, y: cutRow.y });
            await sleep(300);
            const AT = `((l) => { const o = l.querySelector('.ntp-o.on'), r = o.getBoundingClientRect(), b = l.getBoundingClientRect(); return { i: Number(o.dataset.i), top: l.scrollTop, whole: r.top >= b.top - 0.5 && r.bottom <= b.bottom + 0.5 }; })(document.querySelector('.ntp .ntp-l'))`;
            const over = await app.run(AT);
            check(`${tag}: the mouse over it lights it, the list still`, over.i === cutRow.i && over.top === cutRow.top, { cutRow, over });
            await key("ArrowDown", "ArrowDown", 40);
            const after = await app.run(AT);
            check(`${tag}: an arrow brings its row in sight`, after.i === cutRow.i + 1 && after.whole && after.top > over.top, { over, after });
          }
          await mouse({ x: 5, y: 880 });
        }

        const foot = await app.run(`((l) => { l.scrollTop = l.scrollHeight; const last = [...l.querySelectorAll('.ntp-o')].at(-1).getBoundingClientRect(); return { listB: Math.round(l.getBoundingClientRect().bottom), lastB: Math.round(last.bottom), h: innerHeight }; })(document.querySelector('.ntp .ntp-l'))`);
        await shot(`${tag}-3-list-foot`);
        if (d.phone) check(`${tag}: the list runs to the sheet's foot, its last row ${d.installed ? "clear of the home indicator" : "12px clear"}`, foot.listB === foot.h && foot.h - foot.lastB >= (d.installed ? 34 : 12), foot);

        // The list at its foot, then words that leave Home out and still overflow it: the first is back in sight.
        await type("a");
        const s = await app.run(LIST);
        measured[`${tag}-4`] = s;
        await shot(`${tag}-4-search`);
        check(`${tag}: a search from the foot of the list: the first lit, in sight, its group's name right under the field`, s.rows[0].on && s.rows[0].id !== "" && s.list.top === 0 && s.label.pad <= 6 && s.label.under <= 12, { rows: s.rows.slice(0, 2), list: s.list, label: s.label });
        check(`${tag}: that search still overflows the list (or it proves nothing)`, d.name === "tablet" || s.list.scrolls, { list: s.list, n: s.rows.length });
        // Words no place has: what is left stands where the marks stood, never against the frame's edge.
        await type(NOTHING);
        const none = await app.run(NONE);
        measured[`${tag}-7`] = { none, inboxNone };
        await shot(`${tag}-7-no-match`);
        noneOk(tag, none, l.rows[0].lead - l.frame.box[0]);
        check(`${tag}: "No match" drawn as the Inbox's`, J(none) === J(inboxNone), { inbox: inboxNone, here: none });
        await close();

        // Opened, and again after a search, on a project far under the list's foot: on it, and in sight.
        await go(far);
        for (const when of ["opened", "opened again after a search"]) {
          await open();
          const at = await app.run(SEEN);
          measured[`${tag}-8-${when}`] = at;
          check(`${tag}: ${when} on a project far down the list: its row lit, whole, in sight; the search empty`, at.on === far && at.cur && at.words === "" && at.below && at.top > 0 && at.whole, at);
          if (d.phone) check(`${tag}: ${when} there: the row ${d.installed ? "clear of the home indicator" : "12px clear of the sheet's foot"}`, at.clear >= (d.installed ? 34 : 12) - 0.5, at);
          if (when === "opened") await shot(`${tag}-8-far-down`);
          await type("a");
          await close();
        }
      });

      // From the project the last step left it on (`far`): to another, to Home, and from Home to a project.
      const atlas = { id: others["Atlas Launch"], name: "Atlas Launch" };
      const home = { id: "", name: "Home" };
      for (const [leg, to] of [["project to project", atlas], ["project to Home", home], ["Home to project", atlas]]) {
        await step(`${tag}: a pick, ${leg}`, async () => {
          if (d.touch) await tap(".th.fresh .ntp-pill");
          else await app.run(`(document.querySelector('.th.fresh .ntp-pill').click(), true)`);
          await app.until(SHOWN, 10_000);
          await sleep(450);
          const row = `.ntp .ntp-o[data-place="${to.id}"]`;
          await app.run(`(document.querySelector(${J(row)}).scrollIntoView({ block: 'center' }), true)`);
          await sleep(200);
          // The pill pressed is marked, so the one focused after is known to be the new screen's.
          await app.run(`(document.querySelector('.th.fresh .ntp-pill').__old = true)`);
          if (d.touch) await tap(row);
          else await app.run(`(document.querySelector(${J(row)}).click(), true)`);
          await app.until(`${to.id ? `location.hash.includes(${J(to.id)})` : `!location.hash.includes('/p/')`} && document.querySelector('.th.fresh .ntp-pn')?.textContent === ${J(to.name)} && !document.querySelector('.ntp .ntp-l')`, 10_000);
          await sleep(700);
          const h = await app.run(HEAD);
          const ring = await app.run(`((p) => { const cs = getComputedStyle(p); return { fresh: !p.__old, focused: document.activeElement === p, composer: !!document.activeElement?.closest?.('.th.fresh .cmp'), at: document.activeElement?.className?.toString().slice(0, 60) || document.activeElement?.tagName, visible: p.matches(':focus-visible'), outline: cs.outlineStyle, w: cs.outlineWidth, shadow: cs.boxShadow }; })(document.querySelector('.th.fresh .ntp-pill'))`);
          measured[`${tag}-picked, ${leg}`] = { h, ring };
          // Where the words go on: the composer with a mouse, as on any new thread; a finger's stay on the pill it pressed
          // (never the composer, whose keyboard would rise over the screen), so a screen reader is not sent to the page's top.
          check(`${tag}: picked, ${leg}: the focus on ${d.touch ? "the new pill" : "the composer"}`, ring.fresh && (d.touch ? ring.focused : ring.composer), ring);
          check(`${tag}: picked, ${leg}: no ring on the pill`, (ring.outline === "none" || ring.w === "0px") && ring.shadow === "none", ring);
          check(`${tag}: picked, ${leg}: the pill at rest again`, h.fill === measured[`${tag}-1`]?.fill, { rest: measured[`${tag}-1`]?.fill, now: h.fill });
          check(`${tag}: picked, ${leg}: a short name whole in the pill`, !h.cut, h);
        });
      }

      // Where the focus goes as the list opens: by a finger, a mouse, Cmd+J.
      await step(`${tag}: the focus as the list opens`, async () => {
        await go(far);
        await focusOk(tag, !!d.touch, async (name, said) => {
          measured[name] = said;
          await shot(name);
        });
      });

      await step(`${tag}: from Home`, async () => {
        await go(null);
        await open();
        const l = await app.run(LIST);
        check(`${tag}: at rest the first row 8px under the search, nothing of it faded`, Math.abs(l.rows[0].t - l.field.b - 8) <= 0.6, { row: l.rows[0].t, field: l.field });
        check(`${tag}: Home ticked, under the keyboard`, l.rows[0].cur && l.rows[0].on && l.list.top === 0, l.rows[0]);
        await shot(`${tag}-5-home`);
        await close();
      });

      await step(`${tag}: right to left`, async () => {
        await go(long);
        await app.run(`(document.documentElement.dir = 'rtl', true)`);
        await sleep(300);
        const h = await app.run(HEAD);
        check(`${tag}: right to left the pill's insets are mirrored`, h.dir === "rtl" && h.right === h.start && h.left === h.end && parseFloat(h.start) < parseFloat(h.end), h);
        await open();
        const l = await app.run(LIST);
        check(`${tag}: right to left the list in the window, the marks at the right, no sideways scroll`, l.frame.inView && l.rows.every((r) => r.lead > r.nameL) && l.sideways <= 0, { frame: l.frame, sideways: l.sideways });
        check(`${tag}: right to left the search's insets are mirrored`, l.field.dir === "rtl" && l.field.right === (d.touch ? "16px" : "12px") && l.field.left === (d.touch ? "16px" : "8px"), l.field);
        const dirs = await app.run(`[...document.querySelectorAll('.th.fresh .ntp-pn, .ntp .ntp-n')].map((e) => { const cs = getComputedStyle(e); return [cs.direction, cs.textAlign]; })`);
        check(`${tag}: right to left a name is still cut at its own end, beside its mark`, dirs.every(([dir]) => dir === "ltr") && dirs.slice(1).every(([, side]) => side === "right"), dirs[0]);
        check(`${tag}: right to left the group's name over its marks`, Math.abs(l.label.r - l.rows[0].leadR) <= 1, { label: l.label, mark: l.rows[0].leadR });
        await shot(`${tag}-6-rtl`);
        await type(NOTHING);
        const none = await app.run(NONE);
        measured[`${tag}-7b`] = none;
        if (d.phone) await shot(`${tag}-7b-no-match-rtl`);
        noneOk(`${tag}: right to left`, none, l.frame.box[2] - l.rows[0].leadR);
        await close();
      });
      await app.run(`(document.documentElement.removeAttribute('dir'), true)`);
    }
  }
} finally {
  await app.close();
}
const failed = checks.filter((c) => !c.ok);
writeFileSync(join(out, "notes.json"), J({ checks, measured }, null, 2));
console.log(J({ failed, passed: checks.length - failed.length }, null, 2));
process.exit(failed.length ? 1 : 0);
