// A small, deterministic SpreadsheetML writer for the corpus: shared strings, styles, formulas with cached values,
// merged cells, conditional formatting, RTL sheet views, dynamic-array metadata and drawings/charts.
import { XML_DECL, esc } from "./zip.mjs";
import { NS, RT, CT, contentTypes, rels, coreProps, appProps, theme } from "./common.mjs";

export function colName(c) {
  let n = c + 1, s = "";
  while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

// Style indices (cellXfs) exported for fixtures.
export const S = { normal: 0, header: 1, money: 2, pct: 3, date: 4, note: 5, boxed: 6, arabic: 7, int: 8 };

export function stylesXml() {
  return (
    XML_DECL +
    `<styleSheet xmlns="${NS.ssml}" xmlns:mc="${NS.mc}">` +
    `<numFmts count="2"><numFmt numFmtId="164" formatCode="&quot;AED &quot;#,##0.00"/><numFmt numFmtId="165" formatCode="#,##0"/></numFmts>` +
    `<fonts count="4"><font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font>` +
    `<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font>` +
    `<font><i/><sz val="10"/><color rgb="FF6B7280"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font>` +
    `<font><sz val="12"/><color theme="1"/><name val="Arial"/><family val="2"/><charset val="178"/></font></fonts>` +
    `<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>` +
    `<fill><patternFill patternType="solid"><fgColor theme="4"/><bgColor indexed="64"/></patternFill></fill></fills>` +
    `<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>` +
    `<border><left style="thin"><color auto="1"/></left><right style="thin"><color auto="1"/></right><top style="thin"><color auto="1"/></top><bottom style="thin"><color auto="1"/></bottom><diagonal/></border></borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="9">` +
    `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
    `<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>` +
    `<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
    `<xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
    `<xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
    `<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>` +
    `<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>` +
    `<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="right" readingOrder="2"/></xf>` +
    `<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
    `</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
    `<dxfs count="2"><dxf><font><color rgb="FF9C0006"/></font><fill><patternFill><bgColor rgb="FFFFC7CE"/></patternFill></fill></dxf>` +
    `<dxf><font><color rgb="FF006100"/></font><fill><patternFill><bgColor rgb="FFC6EFCE"/></patternFill></fill></dxf></dxfs>` +
    `<tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/></styleSheet>`
  );
}

class SST {
  constructor() { this.list = []; this.index = new Map(); this.refs = 0; }
  id(s) { this.refs++; if (!this.index.has(s)) { this.index.set(s, this.list.length); this.list.push(s); } return this.index.get(s); }
  xml() {
    return XML_DECL + `<sst xmlns="${NS.ssml}" count="${this.refs}" uniqueCount="${this.list.length}">` +
      this.list.map((s) => `<si><t${/^\s|\s$/.test(s) ? ' xml:space="preserve"' : ""}>${esc(s)}</t></si>`).join("") + `</sst>`;
  }
}

/**
 * Cell spec: number | string | { v, s, f, t, cm, ref }:
 *   string -> shared string; { f, v } -> formula with cached value; { f, t:"array", ref } -> array formula.
 */
function cellXml(sst, ref, spec) {
  if (spec === null || spec === undefined) return "";
  const o = typeof spec === "object" ? spec : { v: spec };
  const s = o.s ? ` s="${o.s}"` : "";
  const cm = o.cm ? ` cm="${o.cm}"` : "";
  if (o.f !== undefined) {
    const fAttr = o.t === "array" ? ` t="array" ref="${o.ref}"` : "";
    const isStr = typeof o.v === "string";
    const isBool = typeof o.v === "boolean";
    const tAttr = isStr ? ' t="str"' : isBool ? ' t="b"' : "";
    const v = o.v === undefined ? "" : `<v>${isBool ? (o.v ? 1 : 0) : esc(o.v)}</v>`;
    return `<c r="${ref}"${s}${tAttr}${cm}><f${fAttr}>${esc(o.f)}</f>${v}</c>`;
  }
  if (typeof o.v === "number") return `<c r="${ref}"${s}><v>${o.v}</v></c>`;
  if (typeof o.v === "boolean") return `<c r="${ref}"${s} t="b"><v>${o.v ? 1 : 0}</v></c>`;
  return `<c r="${ref}"${s} t="s"><v>${sst.id(String(o.v))}</v></c>`;
}

function sheetXml(sst, sh, drawingRid) {
  const rows = sh.rows;
  const maxCols = Math.max(1, ...rows.map((r) => (r ? r.length : 0)));
  const dim = `A1:${colName(maxCols - 1)}${Math.max(1, rows.length)}`;
  const view = `<sheetViews><sheetView${sh.rtl ? ' rightToLeft="1"' : ""}${sh.selected ? ' tabSelected="1"' : ""} workbookViewId="0">` +
    (sh.freeze ? `<pane ySplit="${sh.freeze}" topLeftCell="A${sh.freeze + 1}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A${sh.freeze + 1}" sqref="A${sh.freeze + 1}"/>` : "") +
    `</sheetView></sheetViews>`;
  const cols = sh.cols ? `<cols>${sh.cols.map(([min, max, w]) => `<col min="${min}" max="${max}" width="${w}" customWidth="1"/>`).join("")}</cols>` : "";
  const body = [];
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    if (!row) continue;
    const cells = [];
    for (let c = 0; c < row.length; c++) cells.push(cellXml(sst, `${colName(c)}${r + 1}`, row[c]));
    body.push(`<row r="${r + 1}" spans="1:${row.length}">${cells.join("")}</row>`);
  }
  const merges = sh.merges?.length ? `<mergeCells count="${sh.merges.length}">${sh.merges.map((m) => `<mergeCell ref="${m}"/>`).join("")}</mergeCells>` : "";
  const cf = (sh.cf || []).map((x, i) => `<conditionalFormatting sqref="${x.sqref}"><cfRule type="cellIs" dxfId="${x.dxf}" priority="${i + 1}" operator="${x.op}"><formula>${esc(x.formula)}</formula></cfRule></conditionalFormatting>`).join("");
  const dv = sh.dv ? `<dataValidations count="1"><dataValidation type="list" allowBlank="1" showInputMessage="1" showErrorMessage="1" sqref="${sh.dv.sqref}"><formula1>${esc(sh.dv.list)}</formula1></dataValidation></dataValidations>` : "";
  return (
    XML_DECL +
    `<worksheet xmlns="${NS.ssml}" xmlns:r="${NS.r}"><dimension ref="${dim}"/>${view}<sheetFormatPr defaultRowHeight="15"/>${cols}` +
    `<sheetData>${body.join("")}</sheetData>${merges}${cf}${dv}` +
    `<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>` +
    (drawingRid ? `<drawing r:id="${drawingRid}"/>` : "") +
    `</worksheet>`
  );
}

function drawingXml(anchor) {
  const xdr = "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing";
  const [c0, r0, c1, r1] = anchor;
  return (
    XML_DECL +
    `<xdr:wsDr xmlns:xdr="${xdr}" xmlns:a="${NS.a}"><xdr:twoCellAnchor editAs="oneCell">` +
    `<xdr:from><xdr:col>${c0}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${r0}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>` +
    `<xdr:to><xdr:col>${c1}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${r1}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>` +
    `<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="Chart 1"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>` +
    `<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="${NS.c}"><c:chart xmlns:c="${NS.c}" xmlns:r="${NS.r}" r:id="rId1"/></a:graphicData></a:graphic></xdr:graphicFrame>` +
    `<xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>`
  );
}

const DYN_ARRAY_METADATA =
  XML_DECL +
  `<metadata xmlns="${NS.ssml}" xmlns:xda="http://schemas.microsoft.com/office/spreadsheetml/2017/dynamicarray">` +
  `<metadataTypes count="1"><metadataType name="XLDAPR" minSupportedVersion="120000" copy="1" pasteAll="1" pasteValues="1" merge="1" splitFirst="1" rowColShift="1" clearFormats="1" clearComments="1" assign="1" coerce="1" cellMeta="1"/></metadataTypes>` +
  `<futureMetadata name="XLDAPR" count="1"><bk><extLst><ext uri="{bdbb8cdc-fa1e-496e-a857-3c3f30c029c3}"><xda:dynamicArrayProperties fDynamic="1" fCollapsed="0"/></ext></extLst></bk></futureMetadata>` +
  `<cellMetadata count="1"><bk><rc t="1" v="0"/></bk></cellMetadata></metadata>`;

/**
 * @param {{ title: string, sheets: Array<{ name, rows, rtl?, merges?, cf?, cols?, freeze?, chart?: object }>,
 *           definedNames?: Array<[string,string]>, dynamicArrays?: boolean, chartXml?: (sheet) => string }} wb
 * @returns {Array<[string, string|Uint8Array]>} package parts
 */
export function buildXlsx(wb) {
  const sst = new SST();
  const parts = [];
  const overrides = [];
  const wbRels = [];
  const sheetEntries = [];
  let chartN = 0;
  wb.sheets.forEach((sh, i) => {
    const n = i + 1;
    let drawingRid = null;
    if (sh.chart) {
      chartN++;
      drawingRid = "rId1";
      parts.push([`xl/worksheets/_rels/sheet${n}.xml.rels`, rels([["rId1", RT.drawing, `../drawings/drawing${chartN}.xml`]])]);
      parts.push([`xl/drawings/drawing${chartN}.xml`, drawingXml(sh.chart.anchor)]);
      parts.push([`xl/drawings/_rels/drawing${chartN}.xml.rels`, rels([["rId1", RT.chart, `../charts/chart${chartN}.xml`]])]);
      parts.push([`xl/charts/chart${chartN}.xml`, sh.chart.xml]);
      overrides.push([`xl/drawings/drawing${chartN}.xml`, CT.drawing], [`xl/charts/chart${chartN}.xml`, CT.chart]);
    }
    parts.push([`xl/worksheets/sheet${n}.xml`, sheetXml(sst, sh, drawingRid)]);
    overrides.push([`xl/worksheets/sheet${n}.xml`, CT.worksheet]);
    wbRels.push([`rId${n}`, RT.worksheet, `worksheets/sheet${n}.xml`]);
    sheetEntries.push(`<sheet name="${esc(sh.name)}" sheetId="${n}" r:id="rId${n}"/>`);
  });
  const k = wb.sheets.length;
  wbRels.push([`rId${k + 1}`, RT.theme, "theme/theme1.xml"], [`rId${k + 2}`, RT.styles, "styles.xml"], [`rId${k + 3}`, RT.sharedStrings, "sharedStrings.xml"]);
  if (wb.dynamicArrays) wbRels.push([`rId${k + 4}`, RT.sheetMetadata, "metadata.xml"]);
  const names = wb.definedNames?.length ? `<definedNames>${wb.definedNames.map(([n, v]) => `<definedName name="${esc(n)}">${esc(v)}</definedName>`).join("")}</definedNames>` : "";
  const workbook =
    XML_DECL +
    `<workbook xmlns="${NS.ssml}" xmlns:r="${NS.r}"><fileVersion appName="xl" lastEdited="7" lowestEdited="7" rupBuild="27425"/><workbookPr defaultThemeVersion="166925"/>` +
    `<bookViews><workbookView xWindow="0" yWindow="0" windowWidth="28800" windowHeight="16000"/></bookViews>` +
    `<sheets>${sheetEntries.join("")}</sheets>${names}<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`;

  const head = [
    ["[Content_Types].xml", null],
    ["_rels/.rels", rels([["rId1", RT.officeDocument, "xl/workbook.xml"], ["rId2", RT.coreProps, "docProps/core.xml"], ["rId3", RT.extProps, "docProps/app.xml"]])],
    ["docProps/core.xml", coreProps(wb.title, { lang: wb.lang })],
    ["docProps/app.xml", appProps("Microsoft Excel")],
    ["xl/workbook.xml", workbook],
    ["xl/_rels/workbook.xml.rels", rels(wbRels)],
    ["xl/theme/theme1.xml", theme()],
    ["xl/styles.xml", stylesXml()],
  ];
  const tail = [["xl/sharedStrings.xml", sst.xml()]];
  if (wb.dynamicArrays) tail.push(["xl/metadata.xml", DYN_ARRAY_METADATA]);
  overrides.unshift(["xl/workbook.xml", CT.workbook], ["xl/theme/theme1.xml", CT.theme], ["xl/styles.xml", CT.ssStyles], ["xl/sharedStrings.xml", CT.sst], ["docProps/core.xml", CT.core], ["docProps/app.xml", CT.app]);
  if (wb.dynamicArrays) overrides.push(["xl/metadata.xml", CT.sheetMetadata]);
  head[0][1] = contentTypes(overrides);
  return [...head, ...parts, ...tail];
}
