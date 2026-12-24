//! Minimal, valid, empty documents: a workbook with one sheet, a document
//! with one paragraph, a presentation with one title slide. Deterministic
//! (no dates, no random ids), so the same version always writes the same
//! bytes.

use std::io::{Cursor, Write};

use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use crate::package::OfficeKind;
use crate::OfficeError;

const DECL: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
"#;
const PKG_RELS: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const CT_NS: &str = "http://schemas.openxmlformats.org/package/2006/content-types";
const S_NS: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const W_NS: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const P_NS: &str = "http://schemas.openxmlformats.org/presentationml/2006/main";
const A_NS: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";

fn zip(parts: &[(&str, String)]) -> Vec<u8> {
    let mut w = ZipWriter::new(Cursor::new(Vec::new()));
    let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    for (name, data) in parts {
        // Writing to memory cannot fail.
        w.start_file(*name, opts).expect("in-memory zip");
        w.write_all(data.as_bytes()).expect("in-memory zip");
    }
    w.finish().expect("in-memory zip").into_inner()
}

fn rels(items: &[(&str, &str, &str)]) -> String {
    let mut s = format!("{DECL}<Relationships xmlns=\"{PKG_RELS}\">");
    for (id, ty, target) in items {
        let ty = if ty.starts_with("http") {
            ty.to_string()
        } else {
            format!("{REL}/{ty}")
        };
        s.push_str(&format!(
            "<Relationship Id=\"{id}\" Type=\"{ty}\" Target=\"{target}\"/>"
        ));
    }
    s.push_str("</Relationships>");
    s
}

fn content_types(overrides: &[(&str, &str)]) -> String {
    let mut s = format!(
        "{DECL}<Types xmlns=\"{CT_NS}\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/>"
    );
    for (part, ty) in overrides {
        s.push_str(&format!(
            "<Override PartName=\"{part}\" ContentType=\"application/vnd.openxmlformats-{ty}\"/>"
        ));
    }
    s.push_str("</Types>");
    s
}

fn package_rels(main: &str) -> String {
    rels(&[
        ("rId1", "officeDocument", main),
        (
            "rId2",
            "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties",
            "docProps/core.xml",
        ),
        ("rId3", "extended-properties", "docProps/app.xml"),
    ])
}

fn core() -> String {
    format!(
        "{DECL}<cp:coreProperties xmlns:cp=\"http://schemas.openxmlformats.org/package/2006/metadata/core-properties\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:dcterms=\"http://purl.org/dc/terms/\" xmlns:dcmitype=\"http://purl.org/dc/dcmitype/\" xmlns:xsi=\"http://www.w3.org/2001/XMLSchema-instance\"><dc:creator>Pill</dc:creator></cp:coreProperties>"
    )
}

fn app() -> String {
    format!(
        "{DECL}<Properties xmlns=\"http://schemas.openxmlformats.org/officeDocument/2006/extended-properties\" xmlns:vt=\"http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes\"><Application>Pill Office</Application></Properties>"
    )
}

const DOC_PROPS: [(&str, &str); 2] = [
    ("/docProps/core.xml", "package.core-properties+xml"),
    (
        "/docProps/app.xml",
        "officedocument.extended-properties+xml",
    ),
];

/// An empty workbook: one sheet, `Sheet1`.
pub fn blank_xlsx() -> Vec<u8> {
    let mut overrides = vec![
        (
            "/xl/workbook.xml",
            "officedocument.spreadsheetml.sheet.main+xml",
        ),
        (
            "/xl/worksheets/sheet1.xml",
            "officedocument.spreadsheetml.worksheet+xml",
        ),
        ("/xl/styles.xml", "officedocument.spreadsheetml.styles+xml"),
    ];
    overrides.extend(DOC_PROPS);
    let workbook = format!(
        "{DECL}<workbook xmlns=\"{S_NS}\" xmlns:r=\"{REL}\"><bookViews><workbookView xWindow=\"0\" yWindow=\"0\" windowWidth=\"28800\" windowHeight=\"17400\"/></bookViews><sheets><sheet name=\"Sheet1\" sheetId=\"1\" r:id=\"rId1\"/></sheets><calcPr calcId=\"191029\"/></workbook>"
    );
    let sheet = format!(
        "{DECL}<worksheet xmlns=\"{S_NS}\" xmlns:r=\"{REL}\"><dimension ref=\"A1\"/><sheetViews><sheetView tabSelected=\"1\" workbookViewId=\"0\"/></sheetViews><sheetFormatPr defaultRowHeight=\"15\"/><sheetData/><pageMargins left=\"0.7\" right=\"0.7\" top=\"0.75\" bottom=\"0.75\" header=\"0.3\" footer=\"0.3\"/></worksheet>"
    );
    let styles = format!(
        "{DECL}<styleSheet xmlns=\"{S_NS}\"><fonts count=\"1\"><font><sz val=\"11\"/><color rgb=\"FF000000\"/><name val=\"Calibri\"/><family val=\"2\"/></font></fonts><fills count=\"2\"><fill><patternFill patternType=\"none\"/></fill><fill><patternFill patternType=\"gray125\"/></fill></fills><borders count=\"1\"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count=\"1\"><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\"/></cellStyleXfs><cellXfs count=\"1\"><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\"/></cellXfs><cellStyles count=\"1\"><cellStyle name=\"Normal\" xfId=\"0\" builtinId=\"0\"/></cellStyles><dxfs count=\"0\"/><tableStyles count=\"0\" defaultTableStyle=\"TableStyleMedium2\" defaultPivotStyle=\"PivotStyleLight16\"/></styleSheet>"
    );
    zip(&[
        ("[Content_Types].xml", content_types(&overrides)),
        ("_rels/.rels", package_rels("xl/workbook.xml")),
        ("docProps/core.xml", core()),
        ("docProps/app.xml", app()),
        ("xl/workbook.xml", workbook),
        (
            "xl/_rels/workbook.xml.rels",
            rels(&[
                ("rId1", "worksheet", "worksheets/sheet1.xml"),
                ("rId2", "styles", "styles.xml"),
            ]),
        ),
        ("xl/worksheets/sheet1.xml", sheet),
        ("xl/styles.xml", styles),
    ])
}

fn heading(id: &str, name: &str, level: u8, size: u32, before: u32) -> String {
    format!(
        "<w:style w:type=\"paragraph\" w:styleId=\"{id}\"><w:name w:val=\"{name}\"/><w:basedOn w:val=\"Normal\"/><w:next w:val=\"Normal\"/><w:uiPriority w:val=\"9\"/><w:qFormat/><w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before=\"{before}\" w:after=\"80\"/><w:outlineLvl w:val=\"{level}\"/></w:pPr><w:rPr><w:b/><w:bCs/><w:sz w:val=\"{size}\"/><w:szCs w:val=\"{size}\"/></w:rPr></w:style>"
    )
}

fn list_levels(bullet: bool) -> String {
    let mut s = String::new();
    for l in 0..9u32 {
        let (fmt, text) = if bullet {
            ("bullet", "\u{2022}".to_string())
        } else {
            ("decimal", format!("%{}.", l + 1))
        };
        let left = 720 * (l + 1);
        s.push_str(&format!(
            "<w:lvl w:ilvl=\"{l}\"><w:start w:val=\"1\"/><w:numFmt w:val=\"{fmt}\"/><w:lvlText w:val=\"{text}\"/><w:lvlJc w:val=\"left\"/><w:pPr><w:ind w:left=\"{left}\" w:hanging=\"360\"/></w:pPr></w:lvl>"
        ));
    }
    s
}

/// An empty document: one empty paragraph on an A4 page, with Normal,
/// Title, Heading 1–3 and List Paragraph styles and two lists (bullets:
/// `num_id` 1, numbers: `num_id` 2).
pub fn blank_docx() -> Vec<u8> {
    let mut overrides = vec![
        (
            "/word/document.xml",
            "officedocument.wordprocessingml.document.main+xml",
        ),
        (
            "/word/styles.xml",
            "officedocument.wordprocessingml.styles+xml",
        ),
        (
            "/word/settings.xml",
            "officedocument.wordprocessingml.settings+xml",
        ),
        (
            "/word/numbering.xml",
            "officedocument.wordprocessingml.numbering+xml",
        ),
    ];
    overrides.extend(DOC_PROPS);
    let document = format!(
        "{DECL}<w:document xmlns:w=\"{W_NS}\" xmlns:r=\"{REL}\"><w:body><w:p/><w:sectPr><w:pgSz w:w=\"11906\" w:h=\"16838\"/><w:pgMar w:top=\"1440\" w:right=\"1440\" w:bottom=\"1440\" w:left=\"1440\" w:header=\"708\" w:footer=\"708\" w:gutter=\"0\"/><w:cols w:space=\"708\"/></w:sectPr></w:body></w:document>"
    );
    let styles = format!(
        "{DECL}<w:styles xmlns:w=\"{W_NS}\"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii=\"Calibri\" w:hAnsi=\"Calibri\" w:eastAsia=\"Calibri\" w:cs=\"Arial\"/><w:sz w:val=\"22\"/><w:szCs w:val=\"22\"/><w:lang w:val=\"en-US\" w:eastAsia=\"en-US\" w:bidi=\"ar-SA\"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after=\"160\" w:line=\"259\" w:lineRule=\"auto\"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type=\"paragraph\" w:default=\"1\" w:styleId=\"Normal\"><w:name w:val=\"Normal\"/><w:qFormat/></w:style><w:style w:type=\"character\" w:default=\"1\" w:styleId=\"DefaultParagraphFont\"><w:name w:val=\"Default Paragraph Font\"/><w:uiPriority w:val=\"1\"/><w:semiHidden/><w:unhideWhenUsed/></w:style><w:style w:type=\"table\" w:default=\"1\" w:styleId=\"TableNormal\"><w:name w:val=\"Normal Table\"/><w:uiPriority w:val=\"99\"/><w:semiHidden/><w:unhideWhenUsed/><w:tblPr><w:tblInd w:w=\"0\" w:type=\"dxa\"/><w:tblCellMar><w:top w:w=\"0\" w:type=\"dxa\"/><w:left w:w=\"108\" w:type=\"dxa\"/><w:bottom w:w=\"0\" w:type=\"dxa\"/><w:right w:w=\"108\" w:type=\"dxa\"/></w:tblCellMar></w:tblPr></w:style><w:style w:type=\"numbering\" w:default=\"1\" w:styleId=\"NoList\"><w:name w:val=\"No List\"/><w:uiPriority w:val=\"99\"/><w:semiHidden/><w:unhideWhenUsed/></w:style><w:style w:type=\"paragraph\" w:styleId=\"Title\"><w:name w:val=\"Title\"/><w:basedOn w:val=\"Normal\"/><w:next w:val=\"Normal\"/><w:uiPriority w:val=\"10\"/><w:qFormat/><w:pPr><w:spacing w:after=\"80\" w:line=\"240\" w:lineRule=\"auto\"/><w:contextualSpacing/></w:pPr><w:rPr><w:sz w:val=\"56\"/><w:szCs w:val=\"56\"/></w:rPr></w:style>{}{}{}<w:style w:type=\"paragraph\" w:styleId=\"ListParagraph\"><w:name w:val=\"List Paragraph\"/><w:basedOn w:val=\"Normal\"/><w:uiPriority w:val=\"34\"/><w:qFormat/><w:pPr><w:ind w:left=\"720\"/><w:contextualSpacing/></w:pPr></w:style><w:style w:type=\"table\" w:styleId=\"TableGrid\"><w:name w:val=\"Table Grid\"/><w:basedOn w:val=\"TableNormal\"/><w:uiPriority w:val=\"39\"/><w:pPr><w:spacing w:after=\"0\" w:line=\"240\" w:lineRule=\"auto\"/></w:pPr><w:tblPr><w:tblBorders><w:top w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"auto\"/><w:left w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"auto\"/><w:bottom w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"auto\"/><w:right w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"auto\"/><w:insideH w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"auto\"/><w:insideV w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"auto\"/></w:tblBorders></w:tblPr></w:style></w:styles>",
        heading("Heading1", "heading 1", 0, 32, 360),
        heading("Heading2", "heading 2", 1, 28, 160),
        heading("Heading3", "heading 3", 2, 24, 160),
    );
    let settings = format!(
        "{DECL}<w:settings xmlns:w=\"{W_NS}\"><w:defaultTabStop w:val=\"720\"/><w:characterSpacingControl w:val=\"doNotCompress\"/><w:compat><w:compatSetting w:name=\"compatibilityMode\" w:uri=\"http://schemas.microsoft.com/office/word\" w:val=\"15\"/></w:compat></w:settings>"
    );
    let numbering = format!(
        "{DECL}<w:numbering xmlns:w=\"{W_NS}\"><w:abstractNum w:abstractNumId=\"0\"><w:multiLevelType w:val=\"hybridMultilevel\"/>{}</w:abstractNum><w:abstractNum w:abstractNumId=\"1\"><w:multiLevelType w:val=\"hybridMultilevel\"/>{}</w:abstractNum><w:num w:numId=\"1\"><w:abstractNumId w:val=\"0\"/></w:num><w:num w:numId=\"2\"><w:abstractNumId w:val=\"1\"/></w:num></w:numbering>",
        list_levels(true),
        list_levels(false)
    );
    zip(&[
        ("[Content_Types].xml", content_types(&overrides)),
        ("_rels/.rels", package_rels("word/document.xml")),
        ("docProps/core.xml", core()),
        ("docProps/app.xml", app()),
        ("word/document.xml", document),
        (
            "word/_rels/document.xml.rels",
            rels(&[
                ("rId1", "styles", "styles.xml"),
                ("rId2", "settings", "settings.xml"),
                ("rId3", "numbering", "numbering.xml"),
            ]),
        ),
        ("word/styles.xml", styles),
        ("word/settings.xml", settings),
        ("word/numbering.xml", numbering),
    ])
}

fn ns() -> String {
    format!("xmlns:a=\"{A_NS}\" xmlns:r=\"{REL}\" xmlns:p=\"{P_NS}\"")
}

const GROUP: &str = "<p:nvGrpSpPr><p:cNvPr id=\"1\" name=\"\"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x=\"0\" y=\"0\"/><a:ext cx=\"0\" cy=\"0\"/><a:chOff x=\"0\" y=\"0\"/><a:chExt cx=\"0\" cy=\"0\"/></a:xfrm></p:grpSpPr>";

/// A placeholder shape: `ph` is the `p:ph` element's attributes, `xfrm`
/// its position (empty to inherit), `text` its prompt.
fn placeholder(id: u32, name: &str, ph: &str, xfrm: &str, body_pr: &str, text: &str) -> String {
    let sp_pr = if xfrm.is_empty() {
        "<p:spPr/>".to_string()
    } else {
        format!("<p:spPr>{xfrm}<a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom></p:spPr>")
    };
    let para = if text.is_empty() {
        "<a:p><a:endParaRPr lang=\"en-US\"/></a:p>".to_string()
    } else {
        format!("<a:p><a:r><a:rPr lang=\"en-US\"/><a:t>{text}</a:t></a:r><a:endParaRPr lang=\"en-US\"/></a:p>")
    };
    format!(
        "<p:sp><p:nvSpPr><p:cNvPr id=\"{id}\" name=\"{name}\"/><p:cNvSpPr><a:spLocks noGrp=\"1\"/></p:cNvSpPr><p:nvPr><p:ph {ph}/></p:nvPr></p:nvSpPr>{sp_pr}<p:txBody>{body_pr}<a:lstStyle/>{para}</p:txBody></p:sp>"
    )
}

fn xfrm(x: u64, y: u64, cx: u64, cy: u64) -> String {
    format!("<a:xfrm><a:off x=\"{x}\" y=\"{y}\"/><a:ext cx=\"{cx}\" cy=\"{cy}\"/></a:xfrm>")
}

fn theme() -> String {
    let clr = |name: &str, inner: &str| format!("<a:{name}>{inner}</a:{name}>");
    let rgb = |v: &str| format!("<a:srgbClr val=\"{v}\"/>");
    let scheme = [
        clr("dk1", "<a:sysClr val=\"windowText\" lastClr=\"000000\"/>"),
        clr("lt1", "<a:sysClr val=\"window\" lastClr=\"FFFFFF\"/>"),
        clr("dk2", &rgb("44546A")),
        clr("lt2", &rgb("E7E6E6")),
        clr("accent1", &rgb("4472C4")),
        clr("accent2", &rgb("ED7D31")),
        clr("accent3", &rgb("A5A5A5")),
        clr("accent4", &rgb("FFC000")),
        clr("accent5", &rgb("5B9BD5")),
        clr("accent6", &rgb("70AD47")),
        clr("hlink", &rgb("0563C1")),
        clr("folHlink", &rgb("954F72")),
    ]
    .concat();
    let fill = "<a:solidFill><a:schemeClr val=\"phClr\"/></a:solidFill>";
    let fills = fill.repeat(3);
    let lines: String = [6350, 12700, 19050]
        .iter()
        .map(|w| format!("<a:ln w=\"{w}\" cap=\"flat\" cmpd=\"sng\" algn=\"ctr\">{fill}<a:prstDash val=\"solid\"/><a:miter lim=\"800000\"/></a:ln>"))
        .collect();
    let effects = "<a:effectStyle><a:effectLst/></a:effectStyle>".repeat(3);
    let font = |latin: &str| {
        format!("<a:latin typeface=\"{latin}\"/><a:ea typeface=\"\"/><a:cs typeface=\"\"/>")
    };
    format!(
        "{DECL}<a:theme xmlns:a=\"{A_NS}\" name=\"Office Theme\"><a:themeElements><a:clrScheme name=\"Office\">{scheme}</a:clrScheme><a:fontScheme name=\"Office\"><a:majorFont>{}</a:majorFont><a:minorFont>{}</a:minorFont></a:fontScheme><a:fmtScheme name=\"Office\"><a:fillStyleLst>{fills}</a:fillStyleLst><a:lnStyleLst>{lines}</a:lnStyleLst><a:effectStyleLst>{effects}</a:effectStyleLst><a:bgFillStyleLst>{fills}</a:bgFillStyleLst></a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>",
        font("Calibri Light"),
        font("Calibri")
    )
}

/// An empty 16:9 presentation: one title slide, a master with Title Slide
/// and Title and Content layouts, and the Office theme.
pub fn blank_pptx() -> Vec<u8> {
    let mut overrides = vec![
        (
            "/ppt/presentation.xml",
            "officedocument.presentationml.presentation.main+xml",
        ),
        (
            "/ppt/slideMasters/slideMaster1.xml",
            "officedocument.presentationml.slideMaster+xml",
        ),
        (
            "/ppt/slideLayouts/slideLayout1.xml",
            "officedocument.presentationml.slideLayout+xml",
        ),
        (
            "/ppt/slideLayouts/slideLayout2.xml",
            "officedocument.presentationml.slideLayout+xml",
        ),
        (
            "/ppt/slides/slide1.xml",
            "officedocument.presentationml.slide+xml",
        ),
        ("/ppt/theme/theme1.xml", "officedocument.theme+xml"),
        (
            "/ppt/presProps.xml",
            "officedocument.presentationml.presProps+xml",
        ),
        (
            "/ppt/viewProps.xml",
            "officedocument.presentationml.viewProps+xml",
        ),
        (
            "/ppt/tableStyles.xml",
            "officedocument.presentationml.tableStyles+xml",
        ),
    ];
    overrides.extend(DOC_PROPS);
    let ns = ns();
    let presentation = format!(
        "{DECL}<p:presentation {ns} saveSubsetFonts=\"1\"><p:sldMasterIdLst><p:sldMasterId id=\"2147483648\" r:id=\"rId1\"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id=\"256\" r:id=\"rId2\"/></p:sldIdLst><p:sldSz cx=\"12192000\" cy=\"6858000\"/><p:notesSz cx=\"6858000\" cy=\"9144000\"/></p:presentation>"
    );
    let title_style = "<p:titleStyle><a:lvl1pPr algn=\"l\" defTabSz=\"914400\" rtl=\"0\" eaLnBrk=\"1\" latinLnBrk=\"0\" hangingPunct=\"1\"><a:lnSpc><a:spcPct val=\"90000\"/></a:lnSpc><a:spcBef><a:spcPct val=\"0\"/></a:spcBef><a:buNone/><a:defRPr sz=\"4400\" kern=\"1200\"><a:solidFill><a:schemeClr val=\"tx1\"/></a:solidFill><a:latin typeface=\"+mj-lt\"/><a:ea typeface=\"+mj-ea\"/><a:cs typeface=\"+mj-cs\"/></a:defRPr></a:lvl1pPr></p:titleStyle>";
    let body_style = "<p:bodyStyle><a:lvl1pPr marL=\"228600\" indent=\"-228600\" algn=\"l\" defTabSz=\"914400\" rtl=\"0\" eaLnBrk=\"1\" latinLnBrk=\"0\" hangingPunct=\"1\"><a:lnSpc><a:spcPct val=\"90000\"/></a:lnSpc><a:spcBef><a:spcPts val=\"1000\"/></a:spcBef><a:buFont typeface=\"Arial\"/><a:buChar char=\"\u{2022}\"/><a:defRPr sz=\"2800\" kern=\"1200\"><a:solidFill><a:schemeClr val=\"tx1\"/></a:solidFill><a:latin typeface=\"+mn-lt\"/><a:ea typeface=\"+mn-ea\"/><a:cs typeface=\"+mn-cs\"/></a:defRPr></a:lvl1pPr></p:bodyStyle>";
    let other_style =
        "<p:otherStyle><a:defPPr><a:defRPr lang=\"en-US\"/></a:defPPr></p:otherStyle>";
    let body_pr = "<a:bodyPr vert=\"horz\" lIns=\"91440\" tIns=\"45720\" rIns=\"91440\" bIns=\"45720\" rtlCol=\"0\" anchor=\"ctr\"><a:normAutofit/></a:bodyPr>";
    let body_pr_top = "<a:bodyPr vert=\"horz\" lIns=\"91440\" tIns=\"45720\" rIns=\"91440\" bIns=\"45720\" rtlCol=\"0\"><a:normAutofit/></a:bodyPr>";
    let master = format!(
        "{DECL}<p:sldMaster {ns}><p:cSld><p:bg><p:bgRef idx=\"1001\"><a:schemeClr val=\"bg1\"/></p:bgRef></p:bg><p:spTree>{GROUP}{}{}</p:spTree></p:cSld><p:clrMap bg1=\"lt1\" tx1=\"dk1\" bg2=\"lt2\" tx2=\"dk2\" accent1=\"accent1\" accent2=\"accent2\" accent3=\"accent3\" accent4=\"accent4\" accent5=\"accent5\" accent6=\"accent6\" hlink=\"hlink\" folHlink=\"folHlink\"/><p:sldLayoutIdLst><p:sldLayoutId id=\"2147483649\" r:id=\"rId1\"/><p:sldLayoutId id=\"2147483650\" r:id=\"rId2\"/></p:sldLayoutIdLst><p:txStyles>{title_style}{body_style}{other_style}</p:txStyles></p:sldMaster>",
        placeholder(2, "Title Placeholder 1", "type=\"title\"", &xfrm(838200, 365125, 10515600, 1325563), body_pr, "Click to edit Master title style"),
        placeholder(3, "Text Placeholder 2", "type=\"body\" idx=\"1\"", &xfrm(838200, 1825625, 10515600, 4351338), body_pr_top, "Click to edit Master text styles"),
    );
    let layout1 = format!(
        "{DECL}<p:sldLayout {ns} type=\"title\" preserve=\"1\"><p:cSld name=\"Title Slide\"><p:spTree>{GROUP}{}{}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>",
        placeholder(2, "Title 1", "type=\"ctrTitle\"", &xfrm(1524000, 1122363, 9144000, 2387600), "<a:bodyPr anchor=\"b\"/>", "Click to edit Master title style"),
        placeholder(3, "Subtitle 2", "type=\"subTitle\" idx=\"1\"", &xfrm(1524000, 3602038, 9144000, 1655762), "<a:bodyPr/>", "Click to edit Master subtitle style"),
    );
    let layout2 = format!(
        "{DECL}<p:sldLayout {ns} type=\"obj\" preserve=\"1\"><p:cSld name=\"Title and Content\"><p:spTree>{GROUP}{}{}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>",
        placeholder(2, "Title 1", "type=\"title\"", "", "<a:bodyPr/>", "Click to edit Master title style"),
        placeholder(3, "Content Placeholder 2", "idx=\"1\"", "", "<a:bodyPr/>", "Click to edit Master text styles"),
    );
    let slide = format!(
        "{DECL}<p:sld {ns}><p:cSld><p:spTree>{GROUP}{}{}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>",
        placeholder(2, "Title 1", "type=\"ctrTitle\"", "", "<a:bodyPr/>", ""),
        placeholder(3, "Subtitle 2", "type=\"subTitle\" idx=\"1\"", "", "<a:bodyPr/>", ""),
    );
    let pres_props = format!("{DECL}<p:presentationPr {ns}/>");
    let view_props = format!(
        "{DECL}<p:viewPr {ns}><p:normalViewPr><p:restoredLeft sz=\"15620\"/><p:restoredTop sz=\"94660\"/></p:normalViewPr><p:gridSpacing cx=\"76200\" cy=\"76200\"/></p:viewPr>"
    );
    let table_styles = format!(
        "{DECL}<a:tblStyleLst xmlns:a=\"{A_NS}\" def=\"{{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}}\"/>"
    );
    zip(&[
        ("[Content_Types].xml", content_types(&overrides)),
        ("_rels/.rels", package_rels("ppt/presentation.xml")),
        ("docProps/core.xml", core()),
        ("docProps/app.xml", app()),
        ("ppt/presentation.xml", presentation),
        (
            "ppt/_rels/presentation.xml.rels",
            rels(&[
                ("rId1", "slideMaster", "slideMasters/slideMaster1.xml"),
                ("rId2", "slide", "slides/slide1.xml"),
                ("rId3", "presProps", "presProps.xml"),
                ("rId4", "viewProps", "viewProps.xml"),
                ("rId5", "theme", "theme/theme1.xml"),
                ("rId6", "tableStyles", "tableStyles.xml"),
            ]),
        ),
        ("ppt/slideMasters/slideMaster1.xml", master),
        (
            "ppt/slideMasters/_rels/slideMaster1.xml.rels",
            rels(&[
                ("rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"),
                ("rId2", "slideLayout", "../slideLayouts/slideLayout2.xml"),
                ("rId3", "theme", "../theme/theme1.xml"),
            ]),
        ),
        ("ppt/slideLayouts/slideLayout1.xml", layout1),
        (
            "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
            rels(&[("rId1", "slideMaster", "../slideMasters/slideMaster1.xml")]),
        ),
        ("ppt/slideLayouts/slideLayout2.xml", layout2),
        (
            "ppt/slideLayouts/_rels/slideLayout2.xml.rels",
            rels(&[("rId1", "slideMaster", "../slideMasters/slideMaster1.xml")]),
        ),
        ("ppt/slides/slide1.xml", slide),
        (
            "ppt/slides/_rels/slide1.xml.rels",
            rels(&[("rId1", "slideLayout", "../slideLayouts/slideLayout1.xml")]),
        ),
        ("ppt/theme/theme1.xml", theme()),
        ("ppt/presProps.xml", pres_props),
        ("ppt/viewProps.xml", view_props),
        ("ppt/tableStyles.xml", table_styles),
    ])
}

/// A blank document of a kind (`xlsx`, `docx` or `pptx`).
pub fn create_blank(kind: OfficeKind) -> Result<Vec<u8>, OfficeError> {
    match kind {
        OfficeKind::Xlsx => Ok(blank_xlsx()),
        OfficeKind::Docx => Ok(blank_docx()),
        OfficeKind::Pptx => Ok(blank_pptx()),
        other => Err(OfficeError::UnsupportedPackage(format!(
            "no blank template for {other:?}"
        ))),
    }
}
