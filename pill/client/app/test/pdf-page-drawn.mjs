// The painted-page wait shared by the PDF browser tests: true once the PDF viewer's first page under `root` is really
// drawn, not merely mounted. Each test passes `pageDrawn(root)` (an expression, run in the page) to its own `until`.
// Page-agnostic: it says *a* page is painted, not *which*. After a turn, the old page's pixels pass it until the new
// page's render resets the canvas, so a test that turns pages also waits on that page's own words (its text layer).
//
// What it checks, and why each part is needed:
//   - a `.dla-pdf-canvas` under `root` whose page box is shown and whose CSS size a render has set: a fresh <canvas> is
//     300x150 before pdf.js opens anything, so `width > 10` or `width > 0` is true the moment it mounts (#41701);
//   - paper: an opaque, light pixel (every channel 200 or more). pdf.js opens the canvas with
//     `getContext("2d", { alpha: false })`, so a canvas resized before its next render (a fit, a zoom) clears to opaque
//     *black*, not transparent: opacity alone passes a blank, resized page. pdf.js lays a white sheet down first, and
//     the viewer keeps true paper in both themes (the page is never inverted; Dim paper is a CSS filter, which a
//     canvas's pixels never see), so a light pixel means pdf.js has drawn this size of page;
//   - ink: an opaque, dark pixel (any channel under 200): the page's words. A render cancelled between the sheet and
//     its words leaves an opaque, blank page (#41781). Every sample PDF the tests open holds words.
// Read through a copy at the canvas's own size, never through pdf.js's own context.
//
// The geometry-only check (`DRAWN_CANVAS` in `pdf-editor-browser.test.mjs`) says where a page sits; this says what is
// painted on it. Wait on this one whenever a test reads, compares or pictures pixels.

/** The check itself, as source: `(root) => boolean`, run in the page. A missing root is "not drawn". */
export const PAGE_DRAWN = `(root) => {
  const c = root?.querySelector(".dla-pdf-canvas");
  if (!c || c.closest(".dla-pdf-page")?.hidden || c.style.width === "" || !c.width || !c.height) return false;
  const t = document.createElement("canvas");
  t.width = c.width;
  t.height = c.height;
  const x = t.getContext("2d", { willReadFrequently: true });
  x.drawImage(c, 0, 0);
  const d = x.getImageData(0, 0, t.width, t.height).data;
  let paper = false;
  let ink = false;
  for (let i = 0; i < d.length && !(paper && ink); i += 4) {
    if (d[i + 3] !== 255) continue;
    if (Math.min(d[i], d[i + 1], d[i + 2]) < 200) ink = true;
    else paper = true;
  }
  return paper && ink;
}`;

/**
 * An expression, for a test's `until`, true once the first PDF page under `root` (an expression for an element,
 * `document` by default) is painted with its paper and its words. Page-agnostic: after a page turn, pair it with a
 * check on the new page's text layer.
 * @param {string} [root]
 */
export const pageDrawn = (root = "document") => `(${PAGE_DRAWN})(${root})`;
