// What Windows' High Contrast (`forced-colors: active`) puts on the screen, read by its own pixels: the browser says a
// style's own colour where it paints the system's, so a computed style alone can pass on what no one sees. Shared by
// thread-ergonomics-e2e.test.mjs and high-contrast-forced-colors.test.mjs. And a sheet read without those rules
// (`outsideForced`), for the source checks of its usual look.

import assert from "node:assert/strict";

/**
 * A sheet without its `@media (forced-colors: active)` blocks, whatever stands in them: High Contrast has system colours
 * and edges of its own, which high-contrast-forced-colors.test.mjs holds, so a check of a sheet's usual look reads the rest.
 */
export function outsideForced(css) {
  let out = css;
  for (let at; (at = out.search(/@media[^{}]*\(forced-colors:\s*active\)/)) >= 0; ) {
    let k = out.indexOf("{", at) + 1;
    for (let depth = 1; depth && k < out.length; k++) depth += out[k] === "{" ? 1 : out[k] === "}" ? -1 : 0;
    out = out.slice(0, at) + out.slice(k);
  }
  return out;
}

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** In the page: `__sys` the system's colours in this palette, `__hc(el, pseudo)` how a part is painted. A fill that is not
 * drawn reads the one way (`CLEAR`): forced colours keep its alpha, 0, and say it in the page's colour, white in a light one. */
export const HC = `(() => {
  const sys = (c) => { const e = document.createElement('i'); e.style.cssText = 'forced-color-adjust:none;color:' + c; document.body.append(e); const v = getComputedStyle(e).color; e.remove(); return v; };
  globalThis.__hc = (e, pseudo) => { if (typeof e === 'string') e = document.querySelector(e); if (!e) return null; const s = getComputedStyle(e, pseudo); return { bg: s.backgroundColor.replace(/^rgba\\(\\d+, \\d+, \\d+, 0\\)$/, 'rgba(0, 0, 0, 0)'), ink: s.color, shadow: s.boxShadow, outline: s.outlineStyle, opacity: s.opacity }; };
  globalThis.__edge = (sel) => { const s = getComputedStyle(document.querySelector(sel)); return ['Top', 'Right', 'Bottom', 'Left'].map((k) => (parseFloat(s['border' + k + 'Width']) ? s['border' + k + 'Color'] : null)); };
  return globalThis.__sys = Object.fromEntries(['Canvas', 'CanvasText', 'ButtonFace', 'ButtonText', 'ButtonBorder', 'Highlight', 'HighlightText', 'GrayText', 'Field', 'FieldText', 'Mark', 'MarkText'].map((c) => [c, sys(c)]));
})()`;
export const contrast = (a, b) => {
  const lum = (c) => { const [r, g, b_] = c.map((v) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b_; };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
/**
 * The screen's own pixels. `at`: name to a point's expression ([x, y] in the page). `words`: name to an element's: the tone
 * its words stand on (`on`, a corner of their box) and the one furthest from it in that box (`ink`).
 */
export async function pixels(app, { at = {}, words = {} }) {
  const spots = await app.run(`(() => { const box = (e) => { const g = document.createRange(); g.selectNodeContents(e); const o = e.getBoundingClientRect(), b = e instanceof SVGElement ? o : g.getBoundingClientRect(); return [Math.max(b.left, o.left), b.top, Math.min(b.right, o.right), b.bottom]; }; return { at: { ${Object.entries(at).map(([k, v]) => `${J(k)}: ${v}`).join(", ")} }, words: { ${Object.entries(words).map(([k, v]) => `${J(k)}: box(${v})`).join(", ")} }, w: innerWidth }; })()`);
  const shot = await app.send("Page.captureScreenshot", { format: "png" });
  const read = await app.run(`(async () => {
    const spots = ${J(spots)};
    const img = await createImageBitmap(new Blob([Uint8Array.from(atob(${J(shot.data)}), (c) => c.charCodeAt(0))], { type: 'image/png' }));
    const pen = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height }).getContext('2d', { willReadFrequently: true });
    pen.drawImage(img, 0, 0);
    const k = img.width / spots.w, px = (x, y) => [...pen.getImageData(Math.floor(x * k), Math.floor(y * k), 1, 1).data].slice(0, 3);
    const words = Object.fromEntries(Object.entries(spots.words).map(([name, [l, t, r, b]]) => {
      const seen = new Map();
      for (let y = t; y < b; y += 1 / k) for (let x = l; x < r; x += 1 / k) { const c = px(x, y); seen.set(c.join(), c); }
      return [name, { on: px(l + 0.5, t + 0.5), all: [...seen.values()] }];
    }));
    return { at: Object.fromEntries(Object.entries(spots.at).map(([name, [x, y]]) => [name, px(x, y)])), words };
  })()`);
  for (const w of Object.values(read.words)) {
    w.ink = w.all.reduce((best, c) => (contrast(c, w.on) > contrast(best, w.on) ? c : best), w.on);
    delete w.all;
  }
  return read;
}
/** `rgb(…)` as the three numbers the screen has for it on `ground`: the system's `Highlight` may let some of it through. */
export const rgb = (c, ground) => {
  const [r, g, b, a = 1] = c.match(/[\d.]+/g).map(Number);
  if (a === 1) return [r, g, b];
  assert.ok(ground, `${c} lets its ground through: say which`);
  return rgb(ground).map((v, i) => Math.round([r, g, b][i] * a + v * (1 - a)));
};
export const near = (a, b, by = 24) => a.every((v, i) => Math.abs(v - b[i]) <= by);
/**
 * What is typed in the field `sel`, selected, and the caret in it: each read off the screen, on a run of spaces between two
 * letters, on the system's field colours. The field is then emptied, and `emptied` waited on (what it filters is back).
 * By pixels, since the styles of `::selection` say Pill's colour while the browser paints the field's own.
 */
export async function typed(app, sel, what, emptied = "true") {
  const sys = await app.run(HC);
  const q = (s) => `document.querySelector(${J(s)})`;
  const mouse = (type, x, y, more = {}) => app.send("Input.dispatchMouseEvent", { type, x, y, ...more });
  const gap = 12, value = `H${" ".repeat(gap)}H`;
  const [x, y] = await app.run(`(() => { const b = ${q(sel)}.getBoundingClientRect(); return [(b.left + b.right) / 2, (b.top + b.bottom) / 2]; })()`);
  await mouse("mousePressed", x, y, { button: "left", buttons: 1, clickCount: 1 });
  await mouse("mouseReleased", x, y, { button: "left", clickCount: 1 });
  await app.until(`document.activeElement === ${q(sel)}`, 3_000);
  await app.send("Input.insertText", { text: value });
  await sleep(400);
  // Where the letters and the spaces stand: the words begin at the field's inline padding.
  const at = await app.run(`(() => { const e = ${q(sel)}, b = e.getBoundingClientRect(), s = getComputedStyle(e), pen = document.createElement('canvas').getContext('2d'); pen.font = s.font; pen.letterSpacing = s.letterSpacing === 'normal' ? '0px' : s.letterSpacing; const w = (t) => pen.measureText(t).width, x = b.left + parseFloat(s.paddingLeft); return { value: e.value, caret: s.caretColor, x, y: (b.top + b.bottom) / 2, off: b.right - 40, letter: w('H'), to: w('H' + ' '.repeat(${gap})), mid: w('H' + ' '.repeat(${gap / 2})) }; })()`);
  assert.equal(at.value, value, what);
  assert.ok(at.to - at.letter > 20, `${what}: room between the letters: ${J(at)}`);
  const read = async (points) => Object.values((await pixels(app, { at: Object.fromEntries(points.map((p, i) => [`p${i}`, J(p)])) })).at);
  const furthest = (all, from) => all.reduce((best, c) => (contrast(c, from) > contrast(best, from) ? c : best), from);

  await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2, commands: ["selectAll"] });
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
  assert.deepEqual(await app.run(`[${q(sel)}.selectionStart, ${q(sel)}.selectionEnd]`), [0, value.length], `${what}: all of it selected`);
  await sleep(150);
  const spaces = Array.from({ length: 13 }, (_, i) => [at.x + at.letter + 3 + ((at.to - at.letter - 6) * i) / 12, at.y]);
  const letter = Array.from({ length: Math.ceil(at.letter * 2) * 17 }, (_, i) => [at.x + (i % Math.ceil(at.letter * 2)) / 2, at.y - 4 + Math.floor(i / Math.ceil(at.letter * 2)) / 2]);
  const [ground, ...rest] = await read([[at.off, at.y], ...spaces, ...letter]);
  assert.ok(near(ground, rgb(sys.Field)), `${what}: the field's own ground: ${J(ground)}`);
  const lit = rest.slice(0, spaces.length), ink = furthest(rest.slice(spaces.length), lit[0]);
  const least = Math.min(...lit.map((c) => contrast(c, ground)));

  // The caret between the spaces, over more than one blink.
  await app.run(`(${q(sel)}.setSelectionRange(${1 + gap / 2}, ${1 + gap / 2}), true)`);
  const across = Array.from({ length: 17 }, (_, i) => [at.x + at.mid - 4 + i / 2, at.y]);
  const seen = [];
  for (let i = 0; i < 8; i++) {
    seen.push(...(await read(across)));
    await sleep(130);
  }
  const caret = furthest(seen, ground);
  console.log(`typed in ${what}: ${J({ ground, selected: lit[0], ink, caret, contrast: { selected: least, ink: contrast(ink, lit[0]), caret: contrast(caret, ground) } })}`);
  assert.ok(least >= 4.5, `${what}: what is selected is seen on the field: ${least.toFixed(2)}:1, ${J([lit[0], ground])}`);
  assert.ok(contrast(ink, lit[0]) >= 4.5, `${what}: and read: ${J([ink, lit[0]])}`);
  assert.equal(at.caret, sys.FieldText, `${what}: the caret in the field's own ink`);
  assert.ok(contrast(caret, ground) >= 4.5, `${what}: and seen: ${J([caret, ground])}`);
  await app.run(`(() => { const e = ${q(sel)}; e.value = ''; e.dispatchEvent(new InputEvent('input', { bubbles: true })); e.blur(); return true; })()`);
  await app.until(emptied, 3_000);
  await mouse("mouseMoved", 5, 5);
}
