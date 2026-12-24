// PresentationML helpers for the corpus: master/layouts/theme, shapes, pictures, tables, charts, SmartArt, notes.
import { XML_DECL, esc } from "./zip.mjs";
import { NS, RT, CT, contentTypes, rels, coreProps, appProps, theme } from "./common.mjs";

const P_NS = `xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="${NS.p}"`;
export const EMU = 12700; // per point
const SLD_W = 12192000, SLD_H = 6858000;

const xfrm = ([x, y, w, h], tag = "a:xfrm") => `<${tag}><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></${tag}>`;

/** Paragraph runs: [{ t, b, i, sz, color, lang }] with { rtl, algn, lvl } */
export function apara(runs, o = {}) {
  const rs = (Array.isArray(runs) ? runs : [{ t: runs }])
    .map((r) => {
      const rr = typeof r === "string" ? { t: r } : r;
      const lang = rr.lang || (o.rtl ? "ar-AE" : "en-US");
      const attrs = `lang="${lang}"${rr.sz ? ` sz="${rr.sz}"` : ""}${rr.b ? ' b="1"' : ""}${rr.i ? ' i="1"' : ""} dirty="0"`;
      const fill = rr.color ? `<a:solidFill><a:srgbClr val="${rr.color}"/></a:solidFill>` : "";
      const cs = o.rtl || rr.cs ? `<a:cs typeface="Arial"/>` : "";
      return `<a:r><a:rPr ${attrs}>${fill}${cs}</a:rPr><a:t>${esc(rr.t)}</a:t></a:r>`;
    })
    .join("");
  const pPr = o.rtl || o.algn || o.lvl ? `<a:pPr${o.lvl ? ` lvl="${o.lvl}"` : ""}${o.algn ? ` algn="${o.algn}"` : ""}${o.rtl ? ' rtl="1"' : ""}/>` : "";
  return `<a:p>${pPr}${rs}</a:p>`;
}

/** A shape: placeholder or free text box / preset geometry. */
export function sp({ id, name, ph, box, geom, fill, line, paras = [], rtl = false, anchor }) {
  const nvPr = ph ? `<p:nvPr><p:ph${ph.type ? ` type="${ph.type}"` : ""}${ph.idx !== undefined ? ` idx="${ph.idx}"` : ""}/></p:nvPr>` : "<p:nvPr/>";
  const spPr = `<p:spPr>${box ? xfrm(box) : ""}${geom ? `<a:prstGeom prst="${geom}"><a:avLst/></a:prstGeom>` : ""}${fill ? `<a:solidFill><a:srgbClr val="${fill}"/></a:solidFill>` : ""}${line ? `<a:ln w="12700"><a:solidFill><a:srgbClr val="${line}"/></a:solidFill></a:ln>` : ""}</p:spPr>`;
  const body = paras.length || ph
    ? `<p:txBody><a:bodyPr${ph ? "" : ' wrap="square" rtlCol="' + (rtl ? 1 : 0) + '"'}${anchor ? ` anchor="${anchor}"` : ""}>${ph ? "" : "<a:spAutoFit/>"}</a:bodyPr><a:lstStyle/>${paras.length ? paras.join("") : '<a:p><a:endParaRPr lang="en-US" dirty="0"/></a:p>'}</p:txBody>`
    : "";
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${esc(name)}"/><p:cNvSpPr${ph ? '><a:spLocks noGrp="1"/></p:cNvSpPr>' : ' txBox="' + (geom ? 0 : 1) + '"/>'}${nvPr}</p:nvSpPr>${spPr}${body}</p:sp>`;
}

export function pic({ id, name, rid, box }) {
  return `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="${esc(name)}" descr="Bench image"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm(box)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
}

export function grp({ id, name, box, children }) {
  const [x, y, w, h] = box;
  return `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="${id}" name="${esc(name)}"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/><a:chOff x="${x}" y="${y}"/><a:chExt cx="${w}" cy="${h}"/></a:xfrm></p:grpSpPr>${children.join("")}</p:grpSp>`;
}

export function tableFrame({ id, name, box, rows, rtl = false }) {
  const cols = rows[0].length;
  const cw = Math.floor(box[2] / cols);
  const rh = 370840;
  const grid = `<a:tblGrid>${Array.from({ length: cols }, () => `<a:gridCol w="${cw}"/>`).join("")}</a:tblGrid>`;
  const trs = rows.map((row, ri) => `<a:tr h="${rh}">${row.map((c) => `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${apara([{ t: c, b: ri === 0 }], { rtl })}</a:txBody><a:tcPr/></a:tc>`).join("")}</a:tr>`).join("");
  return (
    `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="${esc(name)}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>${xfrm(box, "p:xfrm")}` +
    `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1" bandRow="1"${rtl ? ' rtl="1"' : ""}><a:tableStyleId>{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}</a:tableStyleId></a:tblPr>${grid}${trs}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`
  );
}

export function chartFrame({ id, name, box, rid }) {
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="${esc(name)}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>${xfrm(box, "p:xfrm")}<a:graphic><a:graphicData uri="${NS.c}"><c:chart xmlns:c="${NS.c}" r:id="${rid}"/></a:graphicData></a:graphic></p:graphicFrame>`;
}

export function smartArtFrame({ id, name, box, rids }) {
  const [dm, lo, qs, cs] = rids;
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="${esc(name)}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>${xfrm(box, "p:xfrm")}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram"><dgm:relIds xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" r:dm="${dm}" r:lo="${lo}" r:qs="${qs}" r:cs="${cs}"/></a:graphicData></a:graphic></p:graphicFrame>`;
}

/** SmartArt parts (basic process): data model, layout def, quick style, colours and the cached drawing. */
export function smartArtParts(n, items, drawingRelId = "rIdDsp") {
  const DGM = "http://schemas.openxmlformats.org/drawingml/2006/diagram";
  const pts = items.map((t, i) => `<dgm:pt modelId="{00000000-0000-4000-8000-0000000000${(10 + i).toString().padStart(2, "0")}}"><dgm:prSet phldrT="[Text]"/><dgm:spPr/><dgm:t><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>${esc(t)}</a:t></a:r></a:p></dgm:t></dgm:pt>`).join("");
  const cxns = items.map((_, i) => `<dgm:cxn modelId="{00000000-0000-4000-8000-0000000000${(40 + i).toString().padStart(2, "0")}}" srcId="{00000000-0000-4000-8000-000000000001}" destId="{00000000-0000-4000-8000-0000000000${(10 + i).toString().padStart(2, "0")}}" srcOrd="${i}" destOrd="0"/>`).join("");
  const data = XML_DECL + `<dgm:dataModel xmlns:dgm="${DGM}" xmlns:a="${NS.a}"><dgm:ptLst><dgm:pt modelId="{00000000-0000-4000-8000-000000000001}" type="doc"><dgm:prSet loTypeId="urn:microsoft.com/office/officeart/2005/8/layout/process1" loCatId="process" qsTypeId="urn:microsoft.com/office/officeart/2005/8/quickstyle/simple1" qsCatId="simple" csTypeId="urn:microsoft.com/office/officeart/2005/8/colors/accent1_2" csCatId="accent1"/><dgm:spPr/><dgm:t><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></dgm:t></dgm:pt>${pts}</dgm:ptLst><dgm:cxnLst>${cxns}</dgm:cxnLst><dgm:bg/><dgm:whole/><dgm:extLst><a:ext uri="http://schemas.microsoft.com/office/drawing/2008/diagram"><dsp:dataModelExt xmlns:dsp="http://schemas.microsoft.com/office/drawing/2008/diagram" relId="${drawingRelId}" minVer="http://schemas.openxmlformats.org/drawingml/2006/diagram"/></a:ext></dgm:extLst></dgm:dataModel>`;
  const layout = XML_DECL + `<dgm:layoutDef xmlns:dgm="${DGM}" xmlns:a="${NS.a}" uniqueId="urn:microsoft.com/office/officeart/2005/8/layout/process1"><dgm:title val=""/><dgm:desc val=""/><dgm:catLst><dgm:cat type="process" pri="1000"/></dgm:catLst><dgm:layoutNode name="Name0"><dgm:varLst><dgm:dir/><dgm:resizeHandles val="exact"/></dgm:varLst><dgm:alg type="lin"/><dgm:shape xmlns:r="${NS.r}" r:blip=""><dgm:adjLst/></dgm:shape><dgm:presOf/><dgm:constrLst><dgm:constr type="w" for="ch" forName="node" refType="w"/></dgm:constrLst><dgm:ruleLst/><dgm:forEach name="Name1" axis="ch" ptType="node"><dgm:layoutNode name="node"><dgm:alg type="tx"/><dgm:shape xmlns:r="${NS.r}" type="roundRect" r:blip=""><dgm:adjLst/></dgm:shape><dgm:presOf axis="desOrSelf" ptType="node"/><dgm:constrLst/><dgm:ruleLst/></dgm:layoutNode></dgm:forEach></dgm:layoutNode></dgm:layoutDef>`;
  const qs = XML_DECL + `<dgm:styleDef xmlns:dgm="${DGM}" xmlns:a="${NS.a}" uniqueId="urn:microsoft.com/office/officeart/2005/8/quickstyle/simple1"><dgm:title val=""/><dgm:desc val=""/><dgm:catLst><dgm:cat type="simple" pri="10100"/></dgm:catLst><dgm:scene3d><a:camera prst="orthographicFront"/><a:lightRig rig="threePt" dir="t"/></dgm:scene3d><dgm:styleLbl name="node1"><dgm:scene3d><a:camera prst="orthographicFront"/><a:lightRig rig="threePt" dir="t"/></dgm:scene3d><dgm:sp3d/><dgm:txPr/><dgm:style><a:lnRef idx="2"><a:scrgbClr r="0" g="0" b="0"/></a:lnRef><a:fillRef idx="1"><a:scrgbClr r="0" g="0" b="0"/></a:fillRef><a:effectRef idx="0"><a:scrgbClr r="0" g="0" b="0"/></a:effectRef><a:fontRef idx="minor"><a:schemeClr val="lt1"/></a:fontRef></dgm:style></dgm:styleLbl></dgm:styleDef>`;
  const colors = XML_DECL + `<dgm:colorsDef xmlns:dgm="${DGM}" xmlns:a="${NS.a}" uniqueId="urn:microsoft.com/office/officeart/2005/8/colors/accent1_2"><dgm:title val=""/><dgm:desc val=""/><dgm:catLst><dgm:cat type="accent1" pri="11200"/></dgm:catLst><dgm:styleLbl name="node1"><dgm:fillClrLst meth="repeat"><a:schemeClr val="accent1"/></dgm:fillClrLst><dgm:linClrLst meth="repeat"><a:schemeClr val="lt1"/></dgm:linClrLst><dgm:effectClrLst/><dgm:txLinClrLst/><dgm:txFillClrLst meth="repeat"><a:schemeClr val="lt1"/></dgm:txFillClrLst><dgm:txEffectClrLst/></dgm:styleLbl></dgm:colorsDef>`;
  const w = 2000000, gap = 400000;
  const shapes = items.map((t, i) => `<dsp:sp modelId="{00000000-0000-4000-8000-0000000000${(70 + i).toString().padStart(2, "0")}}"><dsp:nvSpPr><dsp:cNvPr id="0" name=""/><dsp:cNvSpPr/></dsp:nvSpPr><dsp:spPr><a:xfrm><a:off x="${i * (w + gap)}" y="0"/><a:ext cx="${w}" cy="1000000"/></a:xfrm><a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></dsp:spPr><dsp:style><a:lnRef idx="2"><a:scrgbClr r="0" g="0" b="0"/></a:lnRef><a:fillRef idx="1"><a:scrgbClr r="0" g="0" b="0"/></a:fillRef><a:effectRef idx="0"><a:scrgbClr r="0" g="0" b="0"/></a:effectRef><a:fontRef idx="minor"><a:schemeClr val="lt1"/></a:fontRef></dsp:style><dsp:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>${esc(t)}</a:t></a:r></a:p></dsp:txBody><dsp:txXfrm><a:off x="${i * (w + gap)}" y="0"/><a:ext cx="${w}" cy="1000000"/></dsp:txXfrm></dsp:sp>`).join("");
  const drawing = XML_DECL + `<dsp:drawing xmlns:dgm="${DGM}" xmlns:dsp="http://schemas.microsoft.com/office/drawing/2008/diagram" xmlns:a="${NS.a}"><dsp:spTree><dsp:nvGrpSpPr><dsp:cNvPr id="0" name=""/><dsp:cNvGrpSpPr/></dsp:nvGrpSpPr><dsp:grpSpPr/>${shapes}</dsp:spTree></dsp:drawing>`;
  return [
    [`ppt/diagrams/data${n}.xml`, data, CT.dgmData],
    [`ppt/diagrams/layout${n}.xml`, layout, CT.dgmLayout],
    [`ppt/diagrams/quickStyle${n}.xml`, qs, CT.dgmStyle],
    [`ppt/diagrams/colors${n}.xml`, colors, CT.dgmColors],
    [`ppt/diagrams/drawing${n}.xml`, drawing, CT.dgmDrawing],
  ];
}

const spTreeHead = `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>`;
const clrMap = `bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"`;

function lvlStyles(tag, sz, rtl) {
  return `<p:${tag}>${[1, 2, 3].map((l) => `<a:lvl${l}pPr marL="${(l - 1) * 457200 + (tag === "bodyStyle" ? 228600 : 0)}" indent="${tag === "bodyStyle" ? -228600 : 0}" algn="${rtl ? "r" : "l"}" rtl="${rtl ? 1 : 0}" defTabSz="914400"><a:defRPr sz="${sz - (l - 1) * 400}" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+${tag === "titleStyle" ? "mj" : "mn"}-lt"/><a:ea typeface="+${tag === "titleStyle" ? "mj" : "mn"}-ea"/><a:cs typeface="+${tag === "titleStyle" ? "mj" : "mn"}-cs"/></a:defRPr></a:lvl${l}pPr>`).join("")}</p:${tag}>`;
}

function master(layoutCount, rtl) {
  const ids = Array.from({ length: layoutCount }, (_, i) => `<p:sldLayoutId id="${2147483649 + i}" r:id="rId${i + 1}"/>`).join("");
  return (
    XML_DECL +
    `<p:sldMaster ${P_NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${spTreeHead}` +
    sp({ id: 2, name: "Title Placeholder 1", ph: { type: "title" }, box: [838200, 365125, 10515600, 1325563], paras: [apara("Click to edit Master title style")] }) +
    sp({ id: 3, name: "Text Placeholder 2", ph: { type: "body", idx: 1 }, box: [838200, 1825625, 10515600, 4351338], paras: [apara("Click to edit Master text styles")] }) +
    sp({ id: 4, name: "Footer Placeholder 3", ph: { type: "ftr", idx: 3 }, box: [4038600, 6356350, 4114800, 365125], paras: [apara("Pill Office Bench")] }) +
    `</p:spTree></p:cSld><p:clrMap ${clrMap}/><p:sldLayoutIdLst>${ids}</p:sldLayoutIdLst>` +
    `<p:txStyles>${lvlStyles("titleStyle", 4400, rtl)}${lvlStyles("bodyStyle", 2800, rtl)}${lvlStyles("otherStyle", 1800, rtl)}</p:txStyles></p:sldMaster>`
  );
}

function layout(type, name, shapes) {
  return XML_DECL + `<p:sldLayout ${P_NS} type="${type}" preserve="1"><p:cSld name="${esc(name)}"><p:spTree>${spTreeHead}${shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
}

const LAYOUTS = [
  ["title", "Title Slide", sp({ id: 2, name: "Title 1", ph: { type: "ctrTitle" }, box: [1524000, 1122363, 9144000, 2387600] }) + sp({ id: 3, name: "Subtitle 2", ph: { type: "subTitle", idx: 1 }, box: [1524000, 3602038, 9144000, 1655762] })],
  ["obj", "Title and Content", sp({ id: 2, name: "Title 1", ph: { type: "title" } }) + sp({ id: 3, name: "Content Placeholder 2", ph: { idx: 1 } })],
  ["titleOnly", "Title Only", sp({ id: 2, name: "Title 1", ph: { type: "title" } })],
];

/**
 * @param {{ title, rtl?, slides: Array<{ layout: 0|1|2, shapes: (ctx) => string, notes?: string, rels?: Array, media?: Array }> , extraParts?: Array }} deck
 * Slide `rels` entries are [id, type, target]; `media` is [[path, bytes, contentType?]] added to the package once.
 */
export function buildPptx(deck) {
  const overrides = [
    ["ppt/presentation.xml", CT.presentation], ["ppt/slideMasters/slideMaster1.xml", CT.slideMaster], ["ppt/theme/theme1.xml", CT.theme],
    ["ppt/presProps.xml", CT.presProps], ["ppt/viewProps.xml", CT.viewProps], ["ppt/tableStyles.xml", CT.tableStyles],
    ["docProps/core.xml", CT.core], ["docProps/app.xml", CT.app],
  ];
  const parts = [];
  const media = new Map();
  const hasNotes = deck.slides.some((s) => s.notes);
  LAYOUTS.forEach(([type, name, shapes], i) => {
    parts.push([`ppt/slideLayouts/slideLayout${i + 1}.xml`, layout(type, name, shapes)]);
    parts.push([`ppt/slideLayouts/_rels/slideLayout${i + 1}.xml.rels`, rels([["rId1", RT.slideMaster, "../slideMasters/slideMaster1.xml"]])]);
    overrides.push([`ppt/slideLayouts/slideLayout${i + 1}.xml`, CT.slideLayout]);
  });
  const presRels = [["rId1", RT.slideMaster, "slideMasters/slideMaster1.xml"]];
  const sldIds = [];
  deck.slides.forEach((s, i) => {
    const n = i + 1;
    const r = [["rId1", RT.slideLayout, `../slideLayouts/slideLayout${s.layout + 1}.xml`], ...(s.rels || [])];
    if (s.notes) r.push(["rIdNotes", RT.notesSlide, `../notesSlides/notesSlide${n}.xml`]);
    parts.push([`ppt/slides/slide${n}.xml`, XML_DECL + `<p:sld ${P_NS}><p:cSld><p:spTree>${spTreeHead}${s.shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`]);
    parts.push([`ppt/slides/_rels/slide${n}.xml.rels`, rels(r)]);
    overrides.push([`ppt/slides/slide${n}.xml`, CT.slide]);
    for (const [path, bytes, ct] of s.media || []) if (!media.has(path)) media.set(path, [bytes, ct]);
    presRels.push([`rId${100 + n}`, RT.slide, `slides/slide${n}.xml`]);
    sldIds.push(`<p:sldId id="${255 + n}" r:id="rId${100 + n}"/>`);
    if (s.notes) {
      parts.push([`ppt/notesSlides/notesSlide${n}.xml`, XML_DECL + `<p:notes ${P_NS}><p:cSld><p:spTree>${spTreeHead}` +
        sp({ id: 2, name: "Slide Image Placeholder 1", ph: { type: "sldImg" } }).replace(/<p:txBody>.*<\/p:txBody>/, "") +
        sp({ id: 3, name: "Notes Placeholder 2", ph: { type: "body", idx: 1 }, paras: [apara(s.notes, { rtl: deck.rtl })] }) +
        `</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`]);
      parts.push([`ppt/notesSlides/_rels/notesSlide${n}.xml.rels`, rels([["rId1", RT.notesMaster, "../notesMasters/notesMaster1.xml"], ["rId2", RT.slide, `../slides/slide${n}.xml`]])]);
      overrides.push([`ppt/notesSlides/notesSlide${n}.xml`, CT.notesSlide]);
    }
  });
  for (const [path, , , ct] of deck.extraParts || []) if (ct) overrides.push([path, ct]);
  for (const [path, [, ct]] of media) if (ct) overrides.push([path, ct]);
  presRels.push(["rId2", RT.theme, "theme/theme1.xml"], ["rId3", RT.presProps, "presProps.xml"], ["rId4", RT.viewProps, "viewProps.xml"], ["rId5", RT.tableStyles, "tableStyles.xml"]);
  if (hasNotes) {
    presRels.push(["rId6", RT.notesMaster, "notesMasters/notesMaster1.xml"]);
    overrides.push(["ppt/notesMasters/notesMaster1.xml", CT.notesMaster], ["ppt/theme/theme2.xml", CT.theme]);
    parts.push(["ppt/notesMasters/notesMaster1.xml", XML_DECL + `<p:notesMaster ${P_NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${spTreeHead}${sp({ id: 2, name: "Notes Placeholder 1", ph: { type: "body", idx: 1 }, box: [685800, 4400550, 5486400, 3600450] })}</p:spTree></p:cSld><p:clrMap ${clrMap}/></p:notesMaster>`]);
    parts.push(["ppt/notesMasters/_rels/notesMaster1.xml.rels", rels([["rId1", RT.theme, "../theme/theme2.xml"]])]);
    parts.push(["ppt/theme/theme2.xml", theme("Notes Theme")]);
  }
  const defText = `<p:defaultTextStyle>${[1, 2].map((l) => `<a:lvl${l}pPr marL="${(l - 1) * 457200}" algn="${deck.rtl ? "r" : "l"}" rtl="${deck.rtl ? 1 : 0}" defTabSz="914400"><a:defRPr sz="1800" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl${l}pPr>`).join("")}</p:defaultTextStyle>`;
  const presentation =
    XML_DECL +
    `<p:presentation ${P_NS} saveSubsetFonts="1"${deck.rtl ? ' rtl="1"' : ""}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>` +
    (hasNotes ? `<p:notesMasterIdLst><p:notesMasterId r:id="rId6"/></p:notesMasterIdLst>` : "") +
    `<p:sldIdLst>${sldIds.join("")}</p:sldIdLst><p:sldSz cx="${SLD_W}" cy="${SLD_H}"/><p:notesSz cx="6858000" cy="9144000"/>${defText}</p:presentation>`;
  const names = [...media.keys(), ...(deck.extraParts || []).map(([p]) => p)];
  const anyPng = names.some((p) => p.endsWith(".png"));
  const anyXlsx = names.some((p) => p.endsWith(".xlsx"));
  return [
    ["[Content_Types].xml", contentTypes(overrides, { png: anyPng, xlsx: anyXlsx })],
    ["_rels/.rels", rels([["rId1", RT.officeDocument, "ppt/presentation.xml"], ["rId2", RT.coreProps, "docProps/core.xml"], ["rId3", RT.extProps, "docProps/app.xml"]])],
    ["docProps/core.xml", coreProps(deck.title, { lang: deck.lang })],
    ["docProps/app.xml", appProps("Microsoft Office PowerPoint")],
    ["ppt/presentation.xml", presentation],
    ["ppt/_rels/presentation.xml.rels", rels(presRels)],
    ["ppt/slideMasters/slideMaster1.xml", master(LAYOUTS.length, deck.rtl)],
    ["ppt/slideMasters/_rels/slideMaster1.xml.rels", rels([...LAYOUTS.map((_, i) => [`rId${i + 1}`, RT.slideLayout, `../slideLayouts/slideLayout${i + 1}.xml`]), [`rId${LAYOUTS.length + 1}`, RT.theme, "../theme/theme1.xml"]])],
    ["ppt/theme/theme1.xml", theme()],
    ["ppt/presProps.xml", XML_DECL + `<p:presentationPr ${P_NS}/>`],
    ["ppt/viewProps.xml", XML_DECL + `<p:viewPr ${P_NS}><p:normalViewPr><p:restoredLeft sz="15620"/><p:restoredTop sz="94660"/></p:normalViewPr><p:gridSpacing cx="76200" cy="76200"/></p:viewPr>`],
    ["ppt/tableStyles.xml", XML_DECL + `<a:tblStyleLst xmlns:a="${NS.a}" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`],
    ...parts,
    ...(deck.extraParts || []).map(([p, b]) => [p, b]),
    ...[...media].map(([p, [b]]) => [p, b]),
  ];
}
