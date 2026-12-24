// IronCalc (XLSX I/O + calc) feeding Univer Sheets OSS 1.6 (grid UI): the "replace the calc layer" pairing. Univer
// OSS has no XLSX import/export of its own (that is Univer's commercial exchange service), so the workbook goes
// IronCalc -> IWorkbookData -> Univer, and edits made in Univer go back through IronCalc's writer.
import init, { Model } from "@ironcalc/wasm-xlsx";

let U = null, univer = null, api = null, model = null, snapshot = null, host = null;
const ref = (a1) => { const m = /^([A-Z]+)(\d+)$/.exec(a1); let c = 0; for (const ch of m[1]) c = c * 26 + ch.charCodeAt(0) - 64; return { row: Number(m[2]), col: c }; };

function toWorkbookData() {
  const props = model.getWorksheetsProperties?.() ?? [{ name: "Sheet1" }];
  const sheets = {}, order = [];
  props.forEach((p, i) => {
    const id = `s${i}`;
    const d = model.getSheetDimensions?.(i) ?? { max_row: 60, max_column: 15 };
    const maxR = Math.min(d.max_row ?? d.maxRow ?? 60, 25000), maxC = Math.min(d.max_column ?? d.maxColumn ?? 15, 60);
    const cellData = {};
    for (let r = 1; r <= maxR; r++) for (let c = 1; c <= maxC; c++) {
      const v = model.getFormattedCellValue(i, r, c);
      if (v === "" || v === undefined) continue;
      const content = model.getCellContent?.(i, r, c);
      (cellData[r - 1] ||= {})[c - 1] = content && String(content).startsWith("=") ? { f: content, v } : { v };
    }
    sheets[id] = { id, name: p.name, cellData, rowCount: Math.max(100, maxR + 10), columnCount: Math.max(20, maxC + 2), rightToLeft: 0 };
    order.push(id);
  });
  return { id: "bench", name: "bench", appVersion: "1.6.3", locale: "enUS", sheetOrder: order, sheets, styles: {} };
}

export default {
  id: "univer-ironcalc", version: "univer 1.6.3 + ironcalc 0.9.1", pkg: ["@univerjs/presets", "@univerjs/preset-sheets-core", "@ironcalc/wasm-xlsx"], formats: ["xlsx"],
  async init() {
    const link = document.createElement("link"); link.rel = "stylesheet"; link.href = "/node_modules/@univerjs/preset-sheets-core/lib/index.css"; document.head.append(link);
    U = await import("/out/www/univer-ironcalc.bundle.js");
    await init({ module_or_path: "/node_modules/@ironcalc/wasm-xlsx/wasm_bg.wasm" });
  },
  async open(bytes) { model = Model.fromXlsx(bytes, "bench", "en", "UTC", "en"); snapshot = toWorkbookData(); },
  async render(stage) {
    host = document.createElement("div"); host.id = "univer-host"; host.style.cssText = "width:1280px;height:800px"; stage.append(host);
    const r = U.createUniver({ locale: U.LocaleType.EN_US, locales: { [U.LocaleType.EN_US]: U.mergeLocales(U.sheetsCoreEnUS) }, presets: [U.UniverSheetsCorePreset({ container: host })] });
    univer = r.univer; api = r.univerAPI;
    api.createWorkbook(snapshot);
    await new Promise((res) => setTimeout(res, 300));
    return { mode: "Univer canvas grid", text: JSON.stringify(snapshot.sheets.s0?.cellData ?? {}).slice(0, 20000) };
  },
  async edit(spec) {
    api.getActiveWorkbook().getSheets()[spec.sheet].getRange(spec.ref).setValue(spec.value);
    const v = api.getActiveWorkbook().getSheets()[spec.sheet].getRange(spec.ref).getValue();
    const { row, col } = ref(spec.ref);
    model.setUserInput(spec.sheet, row, col, String(v));
    model.evaluate?.();
    return { univerValue: v };
  },
  async save() { return model.toXlsx(); },
  async close() { try { univer?.dispose?.(); } catch {} univer = api = null; model?.free?.(); model = null; host?.remove(); },
};
