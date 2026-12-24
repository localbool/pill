// Parts every OOXML package shares: content types, relationships, document properties and a DrawingML theme.
import { XML_DECL, esc } from "./zip.mjs";

export const NS = {
  rel: "http://schemas.openxmlformats.org/package/2006/relationships",
  ct: "http://schemas.openxmlformats.org/package/2006/content-types",
  r: "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  a: "http://schemas.openxmlformats.org/drawingml/2006/main",
  c: "http://schemas.openxmlformats.org/drawingml/2006/chart",
  ssml: "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
  w: "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
  p: "http://schemas.openxmlformats.org/presentationml/2006/main",
  mc: "http://schemas.openxmlformats.org/markup-compatibility/2006",
};

export const RT = {
  officeDocument: `${NS.r}/officeDocument`,
  coreProps: "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties",
  extProps: `${NS.r}/extended-properties`,
  worksheet: `${NS.r}/worksheet`,
  styles: `${NS.r}/styles`,
  sharedStrings: `${NS.r}/sharedStrings`,
  theme: `${NS.r}/theme`,
  drawing: `${NS.r}/drawing`,
  chart: `${NS.r}/chart`,
  image: `${NS.r}/image`,
  hyperlink: `${NS.r}/hyperlink`,
  numbering: `${NS.r}/numbering`,
  settings: `${NS.r}/settings`,
  fontTable: `${NS.r}/fontTable`,
  webSettings: `${NS.r}/webSettings`,
  header: `${NS.r}/header`,
  footer: `${NS.r}/footer`,
  footnotes: `${NS.r}/footnotes`,
  endnotes: `${NS.r}/endnotes`,
  comments: `${NS.r}/comments`,
  sheetMetadata: `${NS.r}/sheetMetadata`,
  slide: `${NS.r}/slide`,
  slideLayout: `${NS.r}/slideLayout`,
  slideMaster: `${NS.r}/slideMaster`,
  notesMaster: `${NS.r}/notesMaster`,
  notesSlide: `${NS.r}/notesSlide`,
  presProps: `${NS.r}/presProps`,
  viewProps: `${NS.r}/viewProps`,
  tableStyles: `${NS.r}/tableStyles`,
  package: `${NS.r}/package`,
  dgmData: `${NS.r}/diagramData`,
  dgmLayout: `${NS.r}/diagramLayout`,
  dgmStyle: `${NS.r}/diagramQuickStyle`,
  dgmColors: `${NS.r}/diagramColors`,
  dgmDrawing: "http://schemas.microsoft.com/office/2007/relationships/diagramDrawing",
};

export const CT = {
  rels: "application/vnd.openxmlformats-package.relationships+xml",
  xml: "application/xml",
  png: "image/png",
  xlsxEmbed: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  core: "application/vnd.openxmlformats-package.core-properties+xml",
  app: "application/vnd.openxmlformats-officedocument.extended-properties+xml",
  theme: "application/vnd.openxmlformats-officedocument.theme+xml",
  chart: "application/vnd.openxmlformats-officedocument.drawingml.chart+xml",
  drawing: "application/vnd.openxmlformats-officedocument.drawing+xml",
  workbook: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
  worksheet: "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml",
  ssStyles: "application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml",
  sst: "application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml",
  sheetMetadata: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheetMetadata+xml",
  document: "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml",
  wStyles: "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml",
  numbering: "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml",
  settings: "application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml",
  fontTable: "application/vnd.openxmlformats-officedocument.wordprocessingml.fontTable+xml",
  webSettings: "application/vnd.openxmlformats-officedocument.wordprocessingml.webSettings+xml",
  header: "application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml",
  footer: "application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml",
  footnotes: "application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml",
  endnotes: "application/vnd.openxmlformats-officedocument.wordprocessingml.endnotes+xml",
  comments: "application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml",
  presentation: "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml",
  slide: "application/vnd.openxmlformats-officedocument.presentationml.slide+xml",
  slideLayout: "application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml",
  slideMaster: "application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml",
  notesMaster: "application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml",
  notesSlide: "application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml",
  presProps: "application/vnd.openxmlformats-officedocument.presentationml.presProps+xml",
  viewProps: "application/vnd.openxmlformats-officedocument.presentationml.viewProps+xml",
  tableStyles: "application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml",
  dgmData: "application/vnd.openxmlformats-officedocument.drawingml.diagramData+xml",
  dgmLayout: "application/vnd.openxmlformats-officedocument.drawingml.diagramLayout+xml",
  dgmStyle: "application/vnd.openxmlformats-officedocument.drawingml.diagramStyle+xml",
  dgmColors: "application/vnd.openxmlformats-officedocument.drawingml.diagramColors+xml",
  dgmDrawing: "application/vnd.ms-office.drawingml.diagramDrawing+xml",
};

/** [Content_Types].xml from default extensions and part overrides. */
export function contentTypes(overrides, { png = false, xlsx = false } = {}) {
  const defaults = [
    ["rels", CT.rels],
    ["xml", CT.xml],
    ...(png ? [["png", CT.png]] : []),
    ...(xlsx ? [["xlsx", CT.xlsxEmbed]] : []),
  ];
  return (
    XML_DECL +
    `<Types xmlns="${NS.ct}">` +
    defaults.map(([e, t]) => `<Default Extension="${e}" ContentType="${t}"/>`).join("") +
    overrides.map(([p, t]) => `<Override PartName="/${p}" ContentType="${t}"/>`).join("") +
    `</Types>`
  );
}

/** A .rels part. Each entry: [id, type, target, external?]. */
export function rels(entries) {
  return (
    XML_DECL +
    `<Relationships xmlns="${NS.rel}">` +
    entries
      .map(([id, type, target, ext]) => `<Relationship Id="${id}" Type="${type}" Target="${esc(target)}"${ext ? ' TargetMode="External"' : ""}/>`)
      .join("") +
    `</Relationships>`
  );
}

export function coreProps(title, { lang = "en-US" } = {}) {
  return (
    XML_DECL +
    `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
    `<dc:title>${esc(title)}</dc:title><dc:creator>Pill Office Bench</dc:creator><cp:lastModifiedBy>Pill Office Bench</cp:lastModifiedBy>` +
    `<dc:language>${lang}</dc:language>` +
    `<dcterms:created xsi:type="dcterms:W3CDTF">2026-01-01T00:00:00Z</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">2026-01-01T00:00:00Z</dcterms:modified>` +
    `</cp:coreProperties>`
  );
}

export function appProps(app = "Pill Office Bench") {
  return (
    XML_DECL +
    `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">` +
    `<Application>${esc(app)}</Application><DocSecurity>0</DocSecurity><ScaleCrop>false</ScaleCrop><Company>Pill</Company><LinksUpToDate>false</LinksUpToDate><SharedDoc>false</SharedDoc><HyperlinksChanged>false</HyperlinksChanged><AppVersion>16.0300</AppVersion>` +
    `</Properties>`
  );
}

/** A complete Office-style theme (colour, font and format schemes), with Arabic complex-script fonts set. */
export function theme(name = "Pill Bench") {
  const sys = (n, v) => `<a:${n}><a:srgbClr val="${v}"/></a:${n}>`;
  const solid = (s) => `<a:solidFill><a:schemeClr val="phClr">${s}</a:schemeClr></a:solidFill>`;
  const ln = (w) => `<a:ln w="${w}" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/><a:miter lim="800000"/></a:ln>`;
  const grad = `<a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:schemeClr val="phClr"><a:lumMod val="110000"/><a:satMod val="105000"/><a:tint val="67000"/></a:schemeClr></a:gs><a:gs pos="50000"><a:schemeClr val="phClr"><a:lumMod val="105000"/><a:satMod val="103000"/><a:tint val="73000"/></a:schemeClr></a:gs><a:gs pos="100000"><a:schemeClr val="phClr"><a:lumMod val="105000"/><a:satMod val="109000"/><a:tint val="81000"/></a:schemeClr></a:gs></a:gsLst><a:lin ang="5400000" scaled="0"/></a:gradFill>`;
  const fonts = (latin) =>
    `<a:latin typeface="${latin}" panose="020F0502020204030204"/><a:ea typeface=""/><a:cs typeface=""/><a:font script="Arab" typeface="Times New Roman"/><a:font script="Hebr" typeface="Times New Roman"/><a:font script="Jpan" typeface="Yu Gothic"/>`;
  return (
    XML_DECL +
    `<a:theme xmlns:a="${NS.a}" name="${esc(name)}"><a:themeElements>` +
    `<a:clrScheme name="Office"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>` +
    sys("dk2", "1F2937") + sys("lt2", "E7E6E6") + sys("accent1", "4F46E5") + sys("accent2", "ED7D31") + sys("accent3", "A5A5A5") +
    sys("accent4", "FFC000") + sys("accent5", "5B9BD5") + sys("accent6", "70AD47") + sys("hlink", "0563C1") + sys("folHlink", "954F72") +
    `</a:clrScheme>` +
    `<a:fontScheme name="Office"><a:majorFont>${fonts("Calibri Light")}</a:majorFont><a:minorFont>${fonts("Calibri")}</a:minorFont></a:fontScheme>` +
    `<a:fmtScheme name="Office"><a:fillStyleLst>${solid("")}${grad}${grad}</a:fillStyleLst>` +
    `<a:lnStyleLst>${ln(6350)}${ln(12700)}${ln(19050)}</a:lnStyleLst>` +
    `<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst><a:outerShdw blurRad="57150" dist="19050" dir="5400000" algn="ctr" rotWithShape="0"><a:srgbClr val="000000"><a:alpha val="63000"/></a:srgbClr></a:outerShdw></a:effectLst></a:effectStyle></a:effectStyleLst>` +
    `<a:bgFillStyleLst>${solid("")}${solid("")}${grad}</a:bgFillStyleLst></a:fmtScheme>` +
    `</a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>`
  );
}

/** A clustered bar chart part (c:chartSpace) over a sheet range; `embed` names the r:id of an embedded workbook. */
export function barChart({ title, catRef, valRef, cats, vals, seriesName, embedRid = null, rtl = false }) {
  const strCache = (pts) => `<c:strCache><c:ptCount val="${pts.length}"/>${pts.map((v, i) => `<c:pt idx="${i}"><c:v>${esc(v)}</c:v></c:pt>`).join("")}</c:strCache>`;
  const numCache = (pts) => `<c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${pts.length}"/>${pts.map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join("")}</c:numCache>`;
  return (
    XML_DECL +
    `<c:chartSpace xmlns:c="${NS.c}" xmlns:a="${NS.a}" xmlns:r="${NS.r}"><c:date1904 val="0"/><c:lang val="en-US"/><c:roundedCorners val="0"/>` +
    `<c:chart><c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr${rtl ? ' rtl="1"' : ""}><a:defRPr sz="1400" b="1"/></a:pPr><a:r><a:rPr lang="${rtl ? "ar-AE" : "en-US"}" sz="1400" b="1"/><a:t>${esc(title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>` +
    `<c:autoTitleDeleted val="0"/><c:plotArea><c:layout/><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="0"/>` +
    `<c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:v>${esc(seriesName)}</c:v></c:tx><c:spPr><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></c:spPr><c:invertIfNegative val="0"/>` +
    `<c:cat><c:strRef><c:f>${esc(catRef)}</c:f>${strCache(cats)}</c:strRef></c:cat><c:val><c:numRef><c:f>${esc(valRef)}</c:f>${numCache(vals)}</c:numRef></c:val></c:ser>` +
    `<c:gapWidth val="150"/><c:axId val="111111111"/><c:axId val="222222222"/></c:barChart>` +
    `<c:catAx><c:axId val="111111111"/><c:scaling><c:orientation val="${rtl ? "maxMin" : "minMax"}"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:numFmt formatCode="General" sourceLinked="1"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:crossAx val="222222222"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>` +
    `<c:valAx><c:axId val="222222222"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${rtl ? "r" : "l"}"/><c:majorGridlines/><c:numFmt formatCode="General" sourceLinked="1"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:crossAx val="111111111"/><c:crosses val="autoZero"/><c:crossBetween val="between"/></c:valAx>` +
    `</c:plotArea><c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend><c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart>` +
    (embedRid ? `<c:externalData r:id="${embedRid}"><c:autoUpdate val="0"/></c:externalData>` : "") +
    `</c:chartSpace>`
  );
}
