// F-Office (`@f-office/core` 0.9.x, MIT): Word-faithful DOCX layout and raster rendering in WebAssembly, plus the
// headless `applyEdits` patcher (Office XML edit operations; untouched parts kept). DOCX only. Its default font source
// is the Compatifont CDN; the bench never uses it: every family the document asks for is served one local font file,
// so the zero-external-fetch check is about the engine, not its font defaults.
import { init, Renderer, loadFontsFor, applyEdits } from "@f-office/core";

let renderer = null, doc = null, bytes = null, out = null, fontsAdded = false;
const FONTS = ["/out/fonts/sans.ttf", "/out/fonts/arabic.ttf"];
let fontCache = null;
async function fontBytes() {
  if (!fontCache) fontCache = await Promise.all(FONTS.map(async (u) => { const r = await fetch(u); return r.ok ? new Uint8Array(await r.arrayBuffer()) : null; }));
  return fontCache.filter(Boolean);
}
export default {
  id: "f-office", version: "0.9.1", pkg: ["@f-office/core"], formats: ["docx"],
  async init() { await init(); renderer = new Renderer(); },
  async open(b) {
    bytes = b; out = null;
    const local = await fontBytes();
    if (!fontsAdded) { for (const f of local) renderer.addFont(f); fontsAdded = true; }
    await loadFontsFor(renderer, b, async () => local[0]);
    doc = renderer.openDocx(b, { target: "word-win" });
  },
  async render(stage) {
    const page = doc.renderPage(0, 96);
    const canvas = document.createElement("canvas");
    const img = page.toImageData();
    canvas.width = img.width; canvas.height = img.height;
    canvas.getContext("2d").putImageData(img, 0, 0);
    page.free?.();
    stage.append(canvas);
    return { mode: `canvas raster (${doc.pageCount()} pages)` };
  },
  async edit(spec) {
    const r = applyEdits(bytes, [{ op: "add", part: "word/document.xml", at: "w:document/w:body/w:p[1]", pos: "append", value: `<w:r><w:t xml:space="preserve"> ${spec.text}</w:t></w:r>` }]);
    out = r.docx;
    return { warnings: r.warnings };
  },
  async save() { return out ?? applyEdits(bytes, []).docx; },
  async close() { doc?.free?.(); doc = null; bytes = null; out = null; },
};
