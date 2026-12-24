// A focus ring as the browser paints it, not as it is computed: each edge's midpoint of a box, captured by CDP, the
// pixel on the ring and one further in. And Windows' forced colors (High Contrast), emulated, where box-shadows are
// dropped and colours are the system's.

/** Turns emulated forced colors on (`true`) or clears every emulated media feature (`false`). */
export async function forcedColors(app, on) {
  await app.send("Emulation.setEmulatedMedia", { features: on ? [{ name: "forced-colors", value: "active" }] : [] });
  await app.until(`matchMedia('(forced-colors: active)').matches === ${on}`, 5_000);
}

/**
 * The colour a 2px solid `var(--text)` outline is painted in under `scope` (a page expression for an element), as
 * [r, g, b]: the text colour, or in forced colors the system colour that replaces it. Also whether box-shadows are
 * dropped there, which is how forced colors are told from their media query alone.
 */
export async function ringColour(app, scope) {
  return app.run(`(() => {
    const ref = document.createElement('span');
    ref.style.cssText = 'outline:2px solid var(--text);box-shadow:0 0 0 2px var(--text)';
    ${scope}.append(ref);
    const cs = getComputedStyle(ref), c = cs.outlineColor.match(/[\\d.]+/g).slice(0, 3).map(Number), shadow = cs.boxShadow;
    ref.remove();
    return { rgb: c, shadowDropped: shadow === 'none' };
  })()`);
}

/**
 * The pixels at each edge's midpoint of `box` (page coordinates, CSS px): `ring` on the 2px nearest the edge,
 * `inside` about `inset` px in from it.
 */
export async function edgePixels(app, box, inset = 6) {
  const J = JSON.stringify;
  const s = 8;
  const edges = {
    left: { x: box.x, y: box.y + box.h / 2 - s / 2, at: [1, s / 2], inside: [inset, s / 2] },
    right: { x: box.x + box.w - s, y: box.y + box.h / 2 - s / 2, at: [s - 1, s / 2], inside: [s - inset, s / 2] },
    top: { x: box.x + box.w / 2 - s / 2, y: box.y, at: [s / 2, 1], inside: [s / 2, inset] },
    bottom: { x: box.x + box.w / 2 - s / 2, y: box.y + box.h - s, at: [s / 2, s - 1], inside: [s / 2, s - inset] },
  };
  const out = {};
  for (const [edge, e] of Object.entries(edges)) {
    const shot = await app.send("Page.captureScreenshot", { format: "png", clip: { x: e.x, y: e.y, width: s, height: s, scale: 1 } });
    out[edge] = await app.run(`(async () => {
      const img = new Image(); img.src = 'data:image/png;base64,${shot.data}'; await img.decode();
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
      const g = c.getContext('2d'); g.drawImage(img, 0, 0);
      const k = img.width / ${s}, at = (p) => [...g.getImageData(Math.floor((p[0] + 0.5) * k), Math.floor((p[1] + 0.5) * k), 1, 1).data].slice(0, 3);
      return { ring: at(${J(e.at)}), inside: at(${J(e.inside)}) };
    })()`);
  }
  return out;
}

/** Whether two colours are the same to within a little anti-aliasing. */
export const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 12);
