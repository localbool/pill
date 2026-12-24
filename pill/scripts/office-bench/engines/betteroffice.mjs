// BetterOffice 0.7.x (`@betteroffice/xlsx`, `/docx`, `/pptx`, Apache-2.0): Rust/WASM cores per format. Font CDNs
// (jsDelivr packs, Bunny/Google CSS) are switched off before anything loads, as their docs say, so any external fetch
// the bench sees is the engine's own.
import { configureFontCdn } from "@betteroffice/fonts";
import * as X from "@betteroffice/xlsx";
import * as P from "@betteroffice/pptx";
import * as D from "@betteroffice/docx";

let ext = null, wb = null, deck = null, docModel = null, bytes = null, edited = false;
const ref = (a1) => { const m = /^([A-Z]+)(\d+)$/.exec(a1); let c = 0; for (const ch of m[1]) c = c * 26 + ch.charCodeAt(0) - 64; return { row: Number(m[2]) - 1, col: c - 1 }; };
function firstText(o, depth = 0) {
  if (!o || typeof o !== "object" || depth > 20) return null;
  if (typeof o.text === "string" && o.text.length) return o;
  for (const v of Array.isArray(o) ? o : Object.values(o)) { const r = firstText(v, depth + 1); if (r) return r; }
  return null;
}
/**
 * {slideId, shapeId, storyId, start, end} of the first paragraph of the first text story on slide `index`, read off
 * readContent(): slides carry `id`, shapes `id` with kind "shape", and a story is the object holding `paragraphs`
 * (its id is `storyId` or `id`).
 */
function firstStory(content, index) {
  const slide = (content?.slides ?? [])[index];
  if (!slide) return null;
  let found = null;
  const walk = (o, shapeId) => {
    if (found || !o || typeof o !== "object") return;
    if (Array.isArray(o)) { for (const x of o) walk(x, shapeId); return; }
    const sid = o.kind === "shape" || o.kind === "group" || o.kind === "table" ? o.id : shapeId;
    if (Array.isArray(o.paragraphs) && o.paragraphs.length && (o.storyId || o.id)) {
      const p = o.paragraphs[0];
      const text = typeof o.text === "string" ? o.text : typeof p.text === "string" ? p.text : "";
      const start = p.start ?? p.range?.start ?? 0;
      const end = p.end ?? p.range?.end ?? start + (typeof p.text === "string" ? p.text.length : text.split("\n")[0].length);
      found = { slideId: slide.id, shapeId: o.shapeId ?? sid, storyId: o.storyId ?? o.id, start, end, _keys: Object.keys(p).join(",") };
      return;
    }
    for (const v of Object.values(o)) walk(v, sid);
  };
  walk(slide.shapes, null);
  return found;
}

export default {
  id: "betteroffice", version: "0.7.0", pkg: ["@betteroffice/xlsx", "@betteroffice/docx", "@betteroffice/pptx", "@betteroffice/fonts"], formats: ["xlsx", "docx", "pptx"],
  async init() {
    configureFontCdn({ baseUrl: false, remote: "off" });
    await X.initWasm();
    await P.initWasm();
  },
  async open(b, x) {
    ext = x; bytes = b; edited = false;
    if (x === "xlsx") wb = X.openWorkbook(b);
    else if (x === "pptx") deck = P.openPresentation(b, { fonts: [] });
    else docModel = await D.parseDocx(b);
  },
  async render(stage) {
    if (ext === "xlsx") {
      const png = await wb.renderPng({ sheet: 0, range: "A1:O40" });
      const img = new Image(); img.src = URL.createObjectURL(new Blob([png], { type: "image/png" })); await img.decode(); stage.append(img);
      return { mode: "canvas painter -> PNG" };
    }
    if (ext === "pptx") {
      const frame = deck.layoutSlide(0);
      const canvas = document.createElement("canvas");
      P.sizeCanvasForSlide(canvas, frame, 1);
      await P.paintSlide(canvas.getContext("2d"), frame, 1);
      stage.append(canvas);
      return { mode: "canvas painter" };
    }
    const t = JSON.stringify(docModel).match(/"text":"([^"]*)"/g)?.map((s) => s.slice(8, -1)).join(" ") ?? "";
    return { mode: "parsed model only (page painter needs the yrs session; not wired)", text: t };
  },
  async edit(spec) {
    edited = true;
    if (ext === "xlsx") { const { row, col } = ref(spec.ref); return { result: Object.keys(wb.editCell(spec.sheet, row, col, String(spec.value)) || {}) }; }
    if (ext === "docx") {
      const t = firstText(docModel);
      if (!t) throw new Error("no text run in the parsed model");
      t.text = `${t.text} ${spec.text}`;
      return {};
    }
    // The documented batch: read ids off readContent(), then insertText at the end of the slide's first story.
    const content = await deck.readContent({});
    const target = firstStory(content, spec.slide - 1);
    if (!target) throw new Error(`no story on slide ${spec.slide}: ${JSON.stringify(content).slice(0, 600)}`);
    const { _keys, ...range } = target;
    const res = deck.applyEdits({ expectVersion: deck.version(), steps: [{ op: "insertText", target: { kind: "range", ...range }, at: "end", text: ` ${spec.text}` }] });
    if (res && (res.ok === false || res.refused || res.failure)) throw new Error(`refused: ${JSON.stringify(res).slice(0, 600)}`);
    return { result: { target, changedStories: res?.changedStories } };
  },
  async save() {
    if (ext === "xlsx") return wb.save();
    if (ext === "pptx") return new Uint8Array(deck.save());
    return new Uint8Array(await D.repackDocx(docModel, { updateModifiedDate: false }));
  },
  async close() { wb?.dispose?.(); deck?.dispose?.(); wb = deck = docModel = bytes = null; },
};
