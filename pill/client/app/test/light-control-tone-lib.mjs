// What an element is filled with as it is seen, and what the pointer rests on: shared by the browser tests of a control's
// tone (light-control-tone-browser.test.mjs, light-field-tone-browser.test.mjs).

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * An element's fill as seen (every ground under it painted in turn) and its contrast with what it stands on, whether it is
 * the page's own, and how its words read on it; `pseudo`, those of its `::placeholder`.
 */
export const tone = (el, pseudo = null) => `(() => {
  const e = ${el};
  if (!e) return null;
  const cv = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
  const seen = (all) => { cv.fillStyle = '#fff'; cv.fillRect(0, 0, 1, 1); for (const c of all) { cv.fillStyle = c; cv.fillRect(0, 0, 1, 1); } return [...cv.getImageData(0, 0, 1, 1).data].slice(0, 3); };
  const under = (x) => { const all = []; for (; x; x = x.parentElement) all.unshift(getComputedStyle(x).backgroundColor); return all; };
  const lum = (c) => { const [r, g, b] = c.map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return Math.round(((x + 0.05) / (y + 0.05)) * 1000) / 1000; };
  const probe = document.createElement('i');
  probe.style.cssText = 'display:none;background-color:var(--u-ground)';
  e.append(probe);
  const ground = seen([getComputedStyle(probe).backgroundColor]);
  probe.remove();
  const face = seen(under(e)), on = seen(under(e.parentElement));
  return { face, on, off: ratio(face, on), page: String(face) === String(ground), darker: lum(face) < lum(on), words: ratio(seen([...under(e), getComputedStyle(e, ${JSON.stringify(pseudo)}).color]), face) };
})()`;
/** The mouse's pointer on the middle of `el`, at rest there. */
export async function pointAt(app, el) {
  const at = await app.run(`(() => { const e = ${el}; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
  await sleep(350);
}
export const away = async (app) => {
  await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });
  await sleep(250);
};
