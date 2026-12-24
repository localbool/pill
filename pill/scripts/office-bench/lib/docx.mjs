// WordprocessingML helpers for the corpus: styles, numbering, headers/footers, footnotes, comments, images, bidi.
import { XML_DECL, esc } from "./zip.mjs";
import { NS, RT, CT, contentTypes, rels, coreProps, appProps, theme } from "./common.mjs";

const W_NS = `xmlns:w="${NS.w}" xmlns:r="${NS.r}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="${NS.a}" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:mc="${NS.mc}" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" mc:Ignorable="w14"`;

/** A run: text plus { b, i, u, color, sz, rtl, font, lang } */
export function run(text, o = {}) {
  // CT_RPr element order: rStyle, rFonts, b, bCs, i, color, sz, szCs, u, rtl, lang.
  const pr = [
    o.style ? `<w:rStyle w:val="${o.style}"/>` : "",
    o.font ? `<w:rFonts w:ascii="${o.font}" w:hAnsi="${o.font}" w:cs="${o.font}"/>` : "",
    o.b ? "<w:b/>" : "", o.b && o.rtl ? "<w:bCs/>" : "",
    o.i ? "<w:i/>" : "",
    o.color ? `<w:color w:val="${o.color}"/>` : "",
    o.sz ? `<w:sz w:val="${o.sz}"/><w:szCs w:val="${o.sz}"/>` : "",
    o.u ? '<w:u w:val="single"/>' : "",
    o.rtl ? "<w:rtl/>" : "",
    o.lang ? `<w:lang w:val="en-US" w:bidi="${o.lang}"/>` : "",
  ].join("");
  return `<w:r>${pr ? `<w:rPr>${pr}</w:rPr>` : ""}<w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;
}

/** A paragraph of runs (strings or prebuilt run xml) with { style, bidi, jc, num: [numId, ilvl] } */
export function para(runs, o = {}) {
  const items = (Array.isArray(runs) ? runs : [runs]).map((r) => (r.startsWith("<") ? r : run(r, o.run || {}))).join("");
  const pPr = [
    o.style ? `<w:pStyle w:val="${o.style}"/>` : "",
    o.num ? `<w:numPr><w:ilvl w:val="${o.num[1]}"/><w:numId w:val="${o.num[0]}"/></w:numPr>` : "",
    o.bidi ? "<w:bidi/>" : "",
    o.jc ? `<w:jc w:val="${o.jc}"/>` : "",
  ].join("");
  return `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${items}</w:p>`;
}

export function hyperlink(rid, text) {
  return `<w:hyperlink r:id="${rid}" w:history="1">${run(text, { style: "Hyperlink" })}</w:hyperlink>`;
}

/** A table from rows of cell contents (string, or array of paragraph xml) with optional { bidi, widths, header } */
export function table(rows, o = {}) {
  const widths = o.widths || rows[0].map(() => Math.floor(9000 / rows[0].length));
  const grid = `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>`;
  const tblPr = `<w:tblPr><w:tblStyle w:val="TableGrid"/>${o.bidi ? "<w:bidiVisual/>" : ""}<w:tblW w:w="0" w:type="auto"/><w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>`;
  const body = rows
    .map((row, ri) =>
      `<w:tr>${ri === 0 && o.header ? "<w:trPr><w:tblHeader/></w:trPr>" : ""}` +
      row.map((cell, ci) => {
        const content = Array.isArray(cell) ? cell.join("") : para(cell, { bidi: o.bidi, run: { b: ri === 0 && o.header, rtl: o.rtl } });
        return `<w:tc><w:tcPr><w:tcW w:w="${widths[ci]}" w:type="dxa"/></w:tcPr>${content.endsWith("</w:tbl>") ? content + "<w:p/>" : content}</w:tc>`;
      }).join("") +
      `</w:tr>`)
    .join("");
  return `<w:tbl>${tblPr}${grid}${body}</w:tbl>`;
}

export function inlineImage(rid, { cx = 1828800, cy = 914400, id = 1, name = "Picture 1" } = {}) {
  return (
    `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>` +
    `<wp:docPr id="${id}" name="${name}" descr="Bench image"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
    `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
  );
}

export function stylesXml(extra = "") {
  const heading = (n, sz, color) =>
    `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/>` +
    `<w:pPr><w:keepNext/><w:spacing w:before="240" w:after="80"/><w:outlineLvl w:val="${n - 1}"/></w:pPr><w:rPr><w:rFonts w:asciiTheme="majorHAnsi" w:hAnsiTheme="majorHAnsi" w:cstheme="majorBidi"/><w:b/><w:color w:val="${color}"/><w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/></w:rPr></w:style>`;
  return (
    XML_DECL +
    `<w:styles xmlns:w="${NS.w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:asciiTheme="minorHAnsi" w:eastAsiaTheme="minorEastAsia" w:hAnsiTheme="minorHAnsi" w:cstheme="minorBidi"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US" w:eastAsia="en-US" w:bidi="ar-SA"/></w:rPr></w:rPrDefault>` +
    `<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>` +
    heading(1, 32, "2F5496") + heading(2, 26, "2F5496") + heading(3, 24, "1F3763") +
    `<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:contextualSpacing/></w:pPr><w:rPr><w:rFonts w:asciiTheme="majorHAnsi" w:hAnsiTheme="majorHAnsi"/><w:spacing w:val="-10"/><w:kern w:val="28"/><w:sz w:val="56"/><w:szCs w:val="56"/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:ind w:left="720"/><w:contextualSpacing/></w:pPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Header"><w:name w:val="header"/><w:basedOn w:val="Normal"/><w:pPr><w:tabs><w:tab w:val="center" w:pos="4680"/><w:tab w:val="right" w:pos="9360"/></w:tabs><w:spacing w:after="0"/></w:pPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Footer"><w:name w:val="footer"/><w:basedOn w:val="Normal"/><w:pPr><w:tabs><w:tab w:val="center" w:pos="4680"/><w:tab w:val="right" w:pos="9360"/></w:tabs><w:spacing w:after="0"/></w:pPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="FootnoteText"><w:name w:val="footnote text"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="CommentText"><w:name w:val="annotation text"/><w:basedOn w:val="Normal"/><w:rPr><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:style>` +
    `<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/></w:style>` +
    `<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:basedOn w:val="DefaultParagraphFont"/><w:rPr><w:color w:val="0563C1" w:themeColor="hyperlink"/><w:u w:val="single"/></w:rPr></w:style>` +
    `<w:style w:type="character" w:styleId="FootnoteReference"><w:name w:val="footnote reference"/><w:basedOn w:val="DefaultParagraphFont"/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>` +
    `<w:style w:type="character" w:styleId="CommentReference"><w:name w:val="annotation reference"/><w:basedOn w:val="DefaultParagraphFont"/><w:rPr><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr></w:style>` +
    `<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>` +
    `<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:basedOn w:val="TableNormal"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:left w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:right w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="auto"/></w:tblBorders></w:tblPr></w:style>` +
    extra +
    `</w:styles>`
  );
}

export function numberingXml() {
  const lvl = (i, fmt, text, ind) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${ind}" w:hanging="360"/></w:pPr>${fmt === "bullet" ? '<w:rPr><w:rFonts w:ascii="Symbol" w:hAnsi="Symbol" w:hint="default"/></w:rPr>' : ""}</w:lvl>`;
  return (
    XML_DECL +
    `<w:numbering xmlns:w="${NS.w}">` +
    `<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${lvl(0, "bullet", "", 720)}${lvl(1, "bullet", "o", 1440)}</w:abstractNum>` +
    `<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${lvl(0, "decimal", "%1.", 720)}${lvl(1, "lowerLetter", "%2.", 1440)}</w:abstractNum>` +
    `<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>`
  );
}

const SETTINGS = (extra = "") =>
  XML_DECL +
  `<w:settings xmlns:w="${NS.w}"><w:zoom w:percent="100"/>${extra}<w:defaultTabStop w:val="720"/><w:characterSpacingControl w:val="doNotCompress"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat><w:themeFontLang w:val="en-US" w:bidi="ar-SA"/></w:settings>`;

const FONT_TABLE =
  XML_DECL +
  `<w:fonts xmlns:w="${NS.w}"><w:font w:name="Calibri"><w:panose1 w:val="020F0502020204030204"/><w:charset w:val="00"/><w:family w:val="swiss"/><w:pitch w:val="variable"/></w:font>` +
  `<w:font w:name="Times New Roman"><w:panose1 w:val="02020603050405020304"/><w:charset w:val="00"/><w:family w:val="roman"/><w:pitch w:val="variable"/></w:font>` +
  `<w:font w:name="Arial"><w:panose1 w:val="020B0604020202020204"/><w:charset w:val="00"/><w:family w:val="swiss"/><w:pitch w:val="variable"/></w:font></w:fonts>`;

/**
 * @param {{ title, body: string, sectPr?: string, lang?, header?, footer?, footnotes?: string[], comments?: Array<[id,author,text]>,
 *           images?: Uint8Array[], links?: string[], trackRevisions?: boolean }} d
 */
export function buildDocx(d) {
  const docRels = [
    ["rId1", RT.styles, "styles.xml"],
    ["rId2", RT.settings, "settings.xml"],
    ["rId3", RT.fontTable, "fontTable.xml"],
    ["rId4", RT.theme, "theme/theme1.xml"],
    ["rId5", RT.numbering, "numbering.xml"],
  ];
  const overrides = [
    ["word/document.xml", CT.document], ["word/styles.xml", CT.wStyles], ["word/settings.xml", CT.settings], ["word/fontTable.xml", CT.fontTable],
    ["word/theme/theme1.xml", CT.theme], ["word/numbering.xml", CT.numbering], ["docProps/core.xml", CT.core], ["docProps/app.xml", CT.app],
  ];
  const extraParts = [];
  (d.links || []).forEach((url, i) => docRels.push([`rIdLink${i + 1}`, RT.hyperlink, url, true]));
  (d.images || []).forEach((png, i) => {
    docRels.push([`rIdImg${i + 1}`, RT.image, `media/image${i + 1}.png`]);
    extraParts.push([`word/media/image${i + 1}.png`, png]);
  });
  if (d.header) {
    docRels.push(["rIdHdr1", RT.header, "header1.xml"]);
    overrides.push(["word/header1.xml", CT.header]);
    extraParts.push(["word/header1.xml", XML_DECL + `<w:hdr ${W_NS}>${d.header}</w:hdr>`]);
  }
  if (d.footer) {
    docRels.push(["rIdFtr1", RT.footer, "footer1.xml"]);
    overrides.push(["word/footer1.xml", CT.footer]);
    extraParts.push(["word/footer1.xml", XML_DECL + `<w:ftr ${W_NS}>${d.footer}</w:ftr>`]);
  }
  let settingsExtra = d.trackRevisions ? "<w:trackRevisions/>" : "";
  if (d.footnotes?.length) {
    const sep = (type, id) => `<w:${type} w:type="${id === -1 ? "separator" : "continuationSeparator"}" w:id="${id}"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r>${id === -1 ? "<w:separator/>" : "<w:continuationSeparator/>"}</w:r></w:p></w:${type}>`;
    const notes = d.footnotes.map((t, i) => `<w:footnote w:id="${i + 1}"><w:p><w:pPr><w:pStyle w:val="FootnoteText"/></w:pPr><w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteRef/></w:r>${run(" " + t)}</w:p></w:footnote>`).join("");
    extraParts.push(["word/footnotes.xml", XML_DECL + `<w:footnotes ${W_NS}>${sep("footnote", -1)}${sep("footnote", 0)}${notes}</w:footnotes>`]);
    extraParts.push(["word/endnotes.xml", XML_DECL + `<w:endnotes ${W_NS}>${sep("endnote", -1)}${sep("endnote", 0)}</w:endnotes>`]);
    docRels.push(["rIdFn", RT.footnotes, "footnotes.xml"], ["rIdEn", RT.endnotes, "endnotes.xml"]);
    overrides.push(["word/footnotes.xml", CT.footnotes], ["word/endnotes.xml", CT.endnotes]);
    settingsExtra += `<w:footnotePr><w:footnote w:id="-1"/><w:footnote w:id="0"/></w:footnotePr><w:endnotePr><w:endnote w:id="-1"/><w:endnote w:id="0"/></w:endnotePr>`;
  }
  if (d.comments?.length) {
    const cs = d.comments.map(([id, author, text]) => `<w:comment w:id="${id}" w:author="${esc(author)}" w:date="2026-01-01T00:00:00Z" w:initials="${esc(author.split(" ").map((x) => x[0]).join(""))}"><w:p><w:pPr><w:pStyle w:val="CommentText"/></w:pPr><w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:annotationRef/></w:r>${run(text)}</w:p></w:comment>`).join("");
    extraParts.push(["word/comments.xml", XML_DECL + `<w:comments ${W_NS}>${cs}</w:comments>`]);
    docRels.push(["rIdCmt", RT.comments, "comments.xml"]);
    overrides.push(["word/comments.xml", CT.comments]);
  }
  const sect =
    d.sectPr ??
    `<w:sectPr>${d.header ? '<w:headerReference w:type="default" r:id="rIdHdr1"/>' : ""}${d.footer ? '<w:footerReference w:type="default" r:id="rIdFtr1"/>' : ""}` +
      `<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/><w:cols w:space="720"/>${d.rtlSection ? "<w:bidi/>" : ""}<w:docGrid w:linePitch="360"/></w:sectPr>`;
  const document = XML_DECL + `<w:document ${W_NS}><w:body>${d.body}${sect}</w:body></w:document>`;
  const parts = [
    ["[Content_Types].xml", contentTypes(overrides, { png: (d.images || []).length > 0 })],
    ["_rels/.rels", rels([["rId1", RT.officeDocument, "word/document.xml"], ["rId2", RT.coreProps, "docProps/core.xml"], ["rId3", RT.extProps, "docProps/app.xml"]])],
    ["docProps/core.xml", coreProps(d.title, { lang: d.lang })],
    ["docProps/app.xml", appProps("Microsoft Office Word")],
    ["word/document.xml", document],
    ["word/_rels/document.xml.rels", rels(docRels)],
    ["word/styles.xml", stylesXml(d.extraStyles || "")],
    ["word/settings.xml", SETTINGS(settingsExtra)],
    ["word/fontTable.xml", FONT_TABLE],
    ["word/theme/theme1.xml", theme()],
    ["word/numbering.xml", numberingXml()],
    ...extraParts,
  ];
  return parts;
}
