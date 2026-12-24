// IronCalc 0.9.x (`@ironcalc/wasm-xlsx`: the engine plus its XLSX reader/writer). XLSX only. The engine has no view of
// its own (the `@ironcalc/workbook` React UI is separate), so the bench draws the first 60x15 formatted cells.
import init, { Model } from "@ironcalc/wasm-xlsx";

const ref = (a1) => { const m = /^([A-Z]+)(\d+)$/.exec(a1); let c = 0; for (const ch of m[1]) c = c * 26 + ch.charCodeAt(0) - 64; return { row: Number(m[2]), col: c }; };
let model = null;
export default {
  id: "ironcalc", version: "0.9.1", pkg: ["@ironcalc/wasm-xlsx"], formats: ["xlsx"],
  async init() { await init({ module_or_path: "/node_modules/@ironcalc/wasm-xlsx/wasm_bg.wasm" }); },
  async open(bytes) { model = Model.fromXlsx(bytes, "bench", "en", "UTC", "en"); },
  async render(stage) {
    const table = document.createElement("table");
    let text = "";
    for (let r = 1; r <= 60; r++) {
      const tr = table.insertRow();
      for (let c = 1; c <= 15; c++) { const v = model.getFormattedCellValue(0, r, c); tr.insertCell().textContent = v; text += v + " "; }
    }
    stage.append(table);
    return { mode: "values (host-drawn table)", text };
  },
  async edit(spec) { const { row, col } = ref(spec.ref); model.setUserInput(spec.sheet, row, col, String(spec.value)); model.evaluate?.(); },
  async save() { return model.toXlsx(); },
  async close() { model?.free?.(); model = null; },
};
