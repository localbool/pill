// Oxidocs (`@oxidocs/wasm` 0.10.x, engine crates MPL-2.0): one 62 MB module for all three formats. "Render" here is
// the engine's own layout (layout_document / parse_spreadsheet / parse_presentation), drawn as text; edits use the
// documented edit_docx / edit_xlsx / edit_pptx byte-in, byte-out calls.
import init, * as oxi from "@oxidocs/wasm";

let bytes = null, ext = null, out = null;
const texts = (o, acc = [], d = 0) => {
  if (d > 14 || acc.length > 5000) return acc;
  if (typeof o === "string") acc.push(o);
  else if (Array.isArray(o)) for (const x of o) texts(x, acc, d + 1);
  else if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) if (/text|value|t$|content|runs|paragraphs|pages|blocks|lines|cells|rows|sheets|slides|shapes|elements|items/i.test(k)) texts(v, acc, d + 1);
  return acc;
};
const ref = (a1) => { const m = /^([A-Z]+)(\d+)$/.exec(a1); let c = 0; for (const ch of m[1]) c = c * 26 + ch.charCodeAt(0) - 64; return { row: Number(m[2]) - 1, col: c - 1 }; };
/** Whether the saved package's sheet XML holds the value at the cell (read directly, not through the engine). */
async function cellIs(u8, spec) {
  const { unzipSync, strFromU8 } = await import("fflate");
  const z = unzipSync(u8);
  const sheet = Object.keys(z).filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort()[spec.sheet];
  const xml = strFromU8(z[sheet]);
  const m = new RegExp(`<c r="${spec.ref}"[^>]*>(?:<f>[^<]*</f>)?<v>([^<]*)</v>`).exec(xml);
  return !!m && Number(m[1]) === Number(spec.value);
}

/** Where the edited value landed in the saved sheet XML (for the report when it is not the target cell). */
async function whereIs(u8, spec) {
  const { unzipSync, strFromU8 } = await import("fflate");
  const z = unzipSync(u8);
  const sheet = Object.keys(z).filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort()[spec.sheet];
  const xml = strFromU8(z[sheet]);
  const i = xml.indexOf(String(spec.value));
  return i < 0 ? "value absent from sheet XML" : xml.slice(Math.max(0, i - 120), i + 40);
}

export default {
  id: "oxidocs", version: "0.10.1", pkg: ["@oxidocs/wasm"], formats: ["xlsx", "docx", "pptx"],
  async init() { await init({ module_or_path: "/node_modules/@oxidocs/wasm/oxidocs_wasm_bg.wasm" }); },
  async open(b, x) { bytes = b; ext = x; out = null; },
  async render(stage) {
    const model = ext === "docx" ? oxi.layout_document(bytes) : ext === "xlsx" ? oxi.parse_spreadsheet(bytes) : oxi.parse_presentation(bytes);
    const t = texts(model).join(" ");
    const pre = document.createElement("pre"); pre.textContent = t.slice(0, 5000); stage.append(pre);
    return { mode: "engine layout/model (host-drawn)", text: t };
  },
  async edit(spec) {
    if (spec.kind === "xlsx-cell") {
      // edit_xlsx documents no index base: try 0-based, then 1-based, and keep the one that lands on the cell.
      const { row, col } = ref(spec.ref);
      // Measured in run 3: rows are 1-based and columns 0-based (row 2, col 1 wrote B2). Try that first, then the
      // two uniform bases, and report which one landed.
      const tries = [[row + 1, col, "row 1-based, col 0-based"], [row, col, "0-based"], [row + 1, col + 1, "1-based"]];
      const landed = [];
      for (const [r, c, base] of tries) {
        const candidate = oxi.edit_xlsx(bytes, [{ sheet_index: spec.sheet, row: r, col: c, new_value: String(spec.value), value_type: "number" }]);
        const cells = JSON.stringify(oxi.parse_spreadsheet(candidate)).length;
        landed.push({ base, where: await whereIs(candidate, spec) });
        out = candidate;
        if (await cellIs(candidate, spec)) return { result: { indexBase: base, tried: landed, modelChars: cells } };
      }
      return { result: { indexBase: "neither", tried: landed } };
    }
    else if (spec.kind === "docx-text") out = oxi.edit_docx(bytes, [{ paragraph_index: 0, run_index: 0, new_text: spec.text }]);
    else out = oxi.edit_pptx(bytes, [{ slide_index: spec.slide - 1, shape_index: 0, paragraph_index: 0, run_index: 0, new_text: `Pill Office ${spec.text}` }]);
  },
  // No-op save: the documented "edit nothing" path (an empty edit list) is the engine's save.
  async save() {
    if (out) return out;
    return ext === "docx" ? oxi.edit_docx(bytes, []) : ext === "xlsx" ? oxi.edit_xlsx(bytes, []) : oxi.edit_pptx(bytes, []);
  },
  async close() { bytes = null; out = null; },
};
