//! Minimal, programmatic OOXML fixtures.
#![allow(dead_code)]

use std::io::{Cursor, Read, Write};

use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

pub type Parts = Vec<(String, Vec<u8>)>;

pub fn zip_of(parts: &Parts) -> Vec<u8> {
    let mut w = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, data) in parts {
        let method = if name.ends_with(".png") {
            CompressionMethod::Stored
        } else {
            CompressionMethod::Deflated
        };
        w.start_file(
            name.as_str(),
            SimpleFileOptions::default().compression_method(method),
        )
        .unwrap();
        w.write_all(data).unwrap();
    }
    w.finish().unwrap().into_inner()
}

pub fn part(name: &str, data: &str) -> (String, Vec<u8>) {
    (name.to_string(), data.as_bytes().to_vec())
}

/// Raw (compressed) bytes of an entry, plus its CRC.
pub fn raw_entry(zip: &[u8], name: &str) -> (Vec<u8>, u32) {
    let mut a = ZipArchive::new(Cursor::new(zip)).unwrap();
    let i = a
        .index_for_name(name)
        .unwrap_or_else(|| panic!("no entry {name}"));
    let mut f = a.by_index_raw(i).unwrap();
    let crc = f.crc32();
    let mut v = Vec::new();
    f.read_to_end(&mut v).unwrap();
    (v, crc)
}

pub fn entry_text(zip: &[u8], name: &str) -> String {
    let mut a = ZipArchive::new(Cursor::new(zip)).unwrap();
    let mut f = a
        .by_name(name)
        .unwrap_or_else(|_| panic!("no entry {name}"));
    let mut s = String::new();
    f.read_to_string(&mut s).unwrap();
    s
}

pub fn entry_names(zip: &[u8]) -> Vec<String> {
    let a = ZipArchive::new(Cursor::new(zip)).unwrap();
    a.file_names().map(|n| n.unwrap().into_owned()).collect()
}

/// Replace every occurrence of `from` with `to` (same length) in raw bytes:
/// used to forge entry names the ZIP writer would not produce.
pub fn forge(mut bytes: Vec<u8>, from: &[u8], to: &[u8]) -> Vec<u8> {
    assert_eq!(from.len(), to.len());
    let mut i = 0;
    let mut n = 0;
    while i + from.len() <= bytes.len() {
        if &bytes[i..i + from.len()] == from {
            bytes[i..i + from.len()].copy_from_slice(to);
            n += 1;
            i += from.len();
        } else {
            i += 1;
        }
    }
    assert!(n > 0, "marker not found");
    bytes
}

pub const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89fake-image-bytes";

pub const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG_REL: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const XML_DECL: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#;

pub fn rels(items: &[(&str, &str, &str)]) -> String {
    let mut s = format!("{XML_DECL}\n<Relationships xmlns=\"{PKG_REL}\">");
    for (id, ty, target) in items {
        s.push_str(&format!(
            "<Relationship Id=\"{id}\" Type=\"{REL}/{ty}\" Target=\"{target}\"/>"
        ));
    }
    s.push_str("</Relationships>");
    s
}

pub fn content_types(overrides: &[(&str, &str)]) -> String {
    let mut s = format!(
        "{XML_DECL}\n<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Default Extension=\"png\" ContentType=\"image/png\"/><Default Extension=\"bin\" ContentType=\"application/vnd.ms-office.vbaProject\"/>"
    );
    for (p, t) in overrides {
        s.push_str(&format!("<Override PartName=\"{p}\" ContentType=\"{t}\"/>"));
    }
    s.push_str("</Types>");
    s
}

// -- xlsx -------------------------------------------------------------------

pub const SHEET_MAIN: &str =
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml";
pub const SHEET_MACRO: &str = "application/vnd.ms-excel.sheet.macroEnabled.main+xml";

pub struct XlsxOpts {
    pub chart: bool,
    pub main_type: &'static str,
    pub extra: Parts,
}

impl Default for XlsxOpts {
    fn default() -> Self {
        XlsxOpts {
            chart: true,
            main_type: SHEET_MAIN,
            extra: Vec::new(),
        }
    }
}

pub const SHEET1: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:x14ac="http://schemas.microsoft.com/office/spreadsheetml/2009/9/ac" mc:Ignorable="x14ac" x14ac:custom="keep-me"><dimension ref="A1:C5"/><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetData><row r="1" spans="1:3"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2" spans="1:3" x14ac:dyDescent="0.25"><c r="A2" t="s"><v>2</v></c><c r="B2" s="1"><v>100</v></c><c r="C2"><f t="shared" ref="C2:C3" si="0">B2*2</f><v>200</v></c></row><row r="3" spans="1:3"><c r="A3" t="s"><v>3</v></c><c r="B3" s="1"><v>250.5</v></c><c r="C3"><f t="shared" si="0"/><v>501</v></c></row><row r="4" spans="1:3"><c r="A4" t="inlineStr"><is><t>Total</t></is></c><c r="B4" s="1"><f>SUM(B2:B3)</f><v>350.5</v></c></row><row r="5"><c r="A5" t="e"><f>1/0</f><v>#DIV/0!</v></c><c r="B5" t="b"><v>1</v></c></row></sheetData><mergeCells count="1"><mergeCell ref="A6:B6"/></mergeCells><drawing r:id="rId1"/><extLst><ext uri="{00000000-0000-0000-0000-000000000001}" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"><x14:unknownThing keep="yes"/></ext></extLst></worksheet>"#;

pub const SHEET2: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><dimension ref="A1:A3"/><sheetData><row r="1"><c r="A1"><f>Sales!B4*2</f><v>701</v></c></row><row r="2"><c r="A2"><f>'Sales'!B2+"Sales!B2"</f><v>100</v></c></row><row r="3"><c r="A3" t="s"><v>4</v></c></row></sheetData><hyperlinks><hyperlink ref="A3" location="Sales!A1" display="Back"/></hyperlinks></worksheet>"#;

pub fn xlsx_parts(opts: &XlsxOpts) -> Parts {
    let mut overrides = vec![
        ("/xl/workbook.xml", opts.main_type),
        (
            "/xl/worksheets/sheet1.xml",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml",
        ),
        (
            "/xl/worksheets/sheet2.xml",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml",
        ),
        (
            "/xl/sharedStrings.xml",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml",
        ),
        (
            "/xl/styles.xml",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml",
        ),
        (
            "/xl/calcChain.xml",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.calcChain+xml",
        ),
        (
            "/docProps/app.xml",
            "application/vnd.openxmlformats-officedocument.extended-properties+xml",
        ),
    ];
    if opts.chart {
        overrides.push((
            "/xl/drawings/drawing1.xml",
            "application/vnd.openxmlformats-officedocument.drawing+xml",
        ));
        overrides.push((
            "/xl/charts/chart1.xml",
            "application/vnd.openxmlformats-officedocument.drawingml.chart+xml",
        ));
    }
    let sheet1 = if opts.chart {
        SHEET1.to_string()
    } else {
        SHEET1.replace(r#"<drawing r:id="rId1"/>"#, "")
    };
    let mut parts: Parts = vec![
        part("[Content_Types].xml", &content_types(&overrides)),
        part("_rels/.rels", &rels(&[("rId1", "officeDocument", "xl/workbook.xml"), ("rId2", "extended-properties", "docProps/app.xml")])),
        part("docProps/app.xml", &format!("{XML_DECL}\n<Properties xmlns=\"http://schemas.openxmlformats.org/officeDocument/2006/extended-properties\" xmlns:vt=\"http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes\"><Application>Microsoft Excel</Application><TitlesOfParts><vt:vector size=\"2\" baseType=\"lpstr\"><vt:lpstr>Sales</vt:lpstr><vt:lpstr>Summary</vt:lpstr></vt:vector></TitlesOfParts></Properties>")),
        part("xl/workbook.xml", &format!("{XML_DECL}\n<workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:r=\"{REL}\"><workbookPr/><bookViews><workbookView/></bookViews><sheets><sheet name=\"Sales\" sheetId=\"1\" r:id=\"rId1\"/><sheet name=\"Summary\" sheetId=\"4\" state=\"hidden\" r:id=\"rId2\"/></sheets><definedNames><definedName name=\"Total\">Sales!$B$4</definedName></definedNames><calcPr calcId=\"191029\"/></workbook>")),
        part("xl/_rels/workbook.xml.rels", &rels(&[
            ("rId1", "worksheet", "worksheets/sheet1.xml"),
            ("rId2", "worksheet", "worksheets/sheet2.xml"),
            ("rId3", "sharedStrings", "sharedStrings.xml"),
            ("rId4", "styles", "styles.xml"),
            ("rId5", "calcChain", "calcChain.xml"),
        ])),
        part("xl/worksheets/sheet1.xml", &sheet1),
        part("xl/worksheets/sheet2.xml", SHEET2),
        part("xl/sharedStrings.xml", &format!("{XML_DECL}\n<sst xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" count=\"5\" uniqueCount=\"5\"><si><t>Region</t></si><si><t>Amount</t></si><si><t>North</t></si><si><r><rPr><b/></rPr><t>So</t></r><r><t>uth</t></r><rPh sb=\"0\" eb=\"1\"><t>x</t></rPh></si><si><t>Back to sales</t></si></sst>")),
        part("xl/styles.xml", &format!("{XML_DECL}\n<styleSheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><numFmts count=\"1\"><numFmt numFmtId=\"164\" formatCode=\"0.00&quot; USD&quot;\"/></numFmts><cellXfs count=\"2\"><xf numFmtId=\"0\"/><xf numFmtId=\"164\" applyNumberFormat=\"1\"/></cellXfs></styleSheet>")),
        part("xl/calcChain.xml", &format!("{XML_DECL}\n<calcChain xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><c r=\"C2\" i=\"1\"/><c r=\"C3\"/><c r=\"B4\"/><c r=\"A5\"/><c r=\"A1\" i=\"4\"/><c r=\"A2\"/></calcChain>")),
        ("xl/media/image1.png".to_string(), PNG.to_vec()),
        part("customXml/item1.xml", "<root xmlns=\"urn:custom\"><keep>me</keep></root>"),
    ];
    if opts.chart {
        parts.push(part(
            "xl/worksheets/_rels/sheet1.xml.rels",
            &rels(&[("rId1", "drawing", "../drawings/drawing1.xml")]),
        ));
        parts.push(part("xl/drawings/drawing1.xml", &format!("{XML_DECL}\n<xdr:wsDr xmlns:xdr=\"http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing\" xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" xmlns:c=\"http://schemas.openxmlformats.org/drawingml/2006/chart\" xmlns:r=\"{REL}\"><xdr:twoCellAnchor><xdr:from><xdr:col>4</xdr:col><xdr:row>1</xdr:row></xdr:from><xdr:to><xdr:col>9</xdr:col><xdr:row>15</xdr:row></xdr:to><xdr:graphicFrame><xdr:nvGraphicFramePr><xdr:cNvPr id=\"2\" name=\"Chart 1\"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><a:graphic><a:graphicData uri=\"http://schemas.openxmlformats.org/drawingml/2006/chart\"><c:chart r:id=\"rId1\"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>")));
        parts.push(part(
            "xl/drawings/_rels/drawing1.xml.rels",
            &rels(&[("rId1", "chart", "../charts/chart1.xml")]),
        ));
        parts.push(part("xl/charts/chart1.xml", &format!("{XML_DECL}\n<c:chartSpace xmlns:c=\"http://schemas.openxmlformats.org/drawingml/2006/chart\" xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\"><c:chart><c:plotArea><c:barChart><c:ser><c:idx val=\"0\"/><c:cat><c:strRef><c:f>Sales!$A$2:$A$3</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Sales!$B$2:$B$3</c:f></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>")));
    }
    parts.extend(opts.extra.iter().cloned());
    parts
}

/// A workbook with a chart and drawing (CollaboraPreferred).
pub fn xlsx() -> Vec<u8> {
    zip_of(&xlsx_parts(&XlsxOpts::default()))
}

/// A plain workbook (InstantSafe).
pub fn plain_xlsx() -> Vec<u8> {
    zip_of(&xlsx_parts(&XlsxOpts {
        chart: false,
        ..XlsxOpts::default()
    }))
}

// -- docx -------------------------------------------------------------------

pub const W: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

pub fn docx_parts(tracked: bool) -> Parts {
    let tracked_para = if tracked {
        r#"<w:p w14:paraId="5E6F7081"><w:r><w:t>Old text</w:t></w:r><w:ins w:id="5" w:author="Alex" w:date="2026-01-01T00:00:00Z"><w:r><w:t> added</w:t></w:r></w:ins><w:del w:id="6" w:author="Sam"><w:r><w:delText> removed</w:delText></w:r></w:del></w:p>"#
    } else {
        r#"<w:p w14:paraId="5E6F7081"><w:r><w:t>Closing line</w:t></w:r></w:p>"#
    };
    let document = format!(
        r#"{XML_DECL}
<w:document xmlns:w="{W}" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:r="{REL}" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="w14"><w:body><w:p w14:paraId="1A2B3C4D" w14:textId="77777777"><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Quarterly Plan</w:t></w:r></w:p><w:p w14:paraId="2B3C4D5E"><w:pPr><w:jc w:val="both"/></w:pPr><w:bookmarkStart w:id="0" w:name="intro"/><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Revenue grew </w:t></w:r><w:proofErr w:type="spellStart"/><w:r><w:t>12%.</w:t></w:r><w:bookmarkEnd w:id="0"/></w:p><w:p w14:paraId="3C4D5E6F"><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Risks</w:t></w:r></w:p><w:p w14:paraId="4D5E6F70"><w:commentRangeStart w:id="1"/><w:r><w:t>Supply is tight.</w:t></w:r><w:commentRangeEnd w:id="1"/><w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="1"/></w:r></w:p><w:tbl><w:tblPr/><w:tr><w:tc><w:p><w:r><w:t>Q1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>10</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>Q2</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>12</w:t></w:r></w:p></w:tc></w:tr></w:tbl>{tracked_para}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:body></w:document>"#
    );
    vec![
        part(
            "[Content_Types].xml",
            &content_types(&[
                ("/word/document.xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"),
                ("/word/styles.xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"),
                ("/word/comments.xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"),
                ("/word/theme/theme1.xml", "application/vnd.openxmlformats-officedocument.theme+xml"),
            ]),
        ),
        part("_rels/.rels", &rels(&[("rId1", "officeDocument", "word/document.xml")])),
        part("word/document.xml", &document),
        part(
            "word/_rels/document.xml.rels",
            &rels(&[("rId1", "styles", "styles.xml"), ("rId2", "comments", "comments.xml"), ("rId3", "theme", "theme/theme1.xml"), ("rId4", "image", "media/image1.png")]),
        ),
        part("word/styles.xml", &format!(r#"{XML_DECL}
<w:styles xmlns:w="{W}"><w:style w:type="paragraph" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/></w:style></w:styles>"#)),
        part("word/comments.xml", &format!(r#"{XML_DECL}
<w:comments xmlns:w="{W}"><w:comment w:id="1" w:author="Dana" w:initials="D" w:date="2026-02-02T00:00:00Z"><w:p><w:r><w:t>Check supplier</w:t></w:r></w:p></w:comment></w:comments>"#)),
        part("word/theme/theme1.xml", r#"<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office"><a:themeElements/></a:theme>"#),
        ("word/media/image1.png".to_string(), PNG.to_vec()),
    ]
}

pub fn docx(tracked: bool) -> Vec<u8> {
    zip_of(&docx_parts(tracked))
}

// -- pptx -------------------------------------------------------------------

const P_NS: &str = r#"xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main""#;

fn sp(id: u32, name: &str, ph: Option<&str>, xywh: (i64, i64, i64, i64), paras: &[&str]) -> String {
    let ph = ph
        .map(|t| format!("<p:ph type=\"{t}\"/>"))
        .unwrap_or_default();
    let ps: String = paras
        .iter()
        .map(|t| format!("<a:p><a:pPr algn=\"l\"/><a:r><a:rPr lang=\"en-US\" sz=\"2400\" b=\"1\"/><a:t>{t}</a:t></a:r><a:endParaRPr lang=\"en-US\"/></a:p>"))
        .collect();
    format!(
        "<p:sp><p:nvSpPr><p:cNvPr id=\"{id}\" name=\"{name}\"/><p:cNvSpPr/><p:nvPr>{ph}</p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x=\"{}\" y=\"{}\"/><a:ext cx=\"{}\" cy=\"{}\"/></a:xfrm></p:spPr><p:txBody><a:bodyPr wrap=\"square\"/><a:lstStyle/>{ps}</p:txBody></p:sp>",
        xywh.0, xywh.1, xywh.2, xywh.3
    )
}

fn slide(shapes: &str) -> String {
    format!("{XML_DECL}\n<p:sld {P_NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id=\"1\" name=\"\"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>{shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>")
}

pub fn pptx_parts() -> Parts {
    let slide1 = slide(&format!(
        "{}{}<p:pic><p:nvPicPr><p:cNvPr id=\"4\" name=\"Picture 3\"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed=\"rId3\"/></p:blipFill><p:spPr><a:xfrm><a:off x=\"6000000\" y=\"4000000\"/><a:ext cx=\"1000000\" cy=\"1000000\"/></a:xfrm></p:spPr></p:pic>",
        sp(2, "Title 1", Some("title"), (457200, 274638, 8229600, 1143000), &["Welcome"]),
        sp(3, "Content 2", Some("body"), (457200, 1600200, 8229600, 2000000), &["Point one", "Point two"]),
    ));
    let slide2 = slide(&format!(
        "{}{}{}",
        sp(
            2,
            "Title 1",
            Some("title"),
            (457200, 274638, 8229600, 1143000),
            &["Numbers"]
        ),
        sp(
            3,
            "TextBox 2",
            None,
            (457200, 1000000, 4000000, 1000000),
            &["Overlapping box"]
        ),
        sp(
            4,
            "TextBox 3",
            None,
            (8000000, 6000000, 2000000, 2000000),
            &["Off the edge"]
        ),
    ));
    let notes1 = format!(
        "{XML_DECL}\n<p:notes {P_NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id=\"1\" name=\"\"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id=\"2\" name=\"Slide Image Placeholder 1\"/><p:cNvSpPr/><p:nvPr><p:ph type=\"sldImg\"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp><p:sp><p:nvSpPr><p:cNvPr id=\"3\" name=\"Notes Placeholder 2\"/><p:cNvSpPr/><p:nvPr><p:ph type=\"body\" idx=\"1\"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang=\"en-US\"/><a:t>Say hello</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>"
    );
    let notes_master = format!("{XML_DECL}\n<p:notesMaster {P_NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id=\"1\" name=\"\"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld><p:clrMap bg1=\"lt1\" tx1=\"dk1\" bg2=\"lt2\" tx2=\"dk2\" accent1=\"accent1\" accent2=\"accent2\" accent3=\"accent3\" accent4=\"accent4\" accent5=\"accent5\" accent6=\"accent6\" hlink=\"hlink\" folHlink=\"folHlink\"/></p:notesMaster>");
    let layout = format!("{XML_DECL}\n<p:sldLayout {P_NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id=\"1\" name=\"\"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld></p:sldLayout>");
    vec![
        part(
            "[Content_Types].xml",
            &content_types(&[
                ("/ppt/presentation.xml", "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"),
                ("/ppt/slides/slide1.xml", "application/vnd.openxmlformats-officedocument.presentationml.slide+xml"),
                ("/ppt/slides/slide2.xml", "application/vnd.openxmlformats-officedocument.presentationml.slide+xml"),
                ("/ppt/slideLayouts/slideLayout1.xml", "application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"),
                ("/ppt/notesSlides/notesSlide1.xml", "application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"),
                ("/ppt/notesMasters/notesMaster1.xml", "application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml"),
            ]),
        ),
        part("_rels/.rels", &rels(&[("rId1", "officeDocument", "ppt/presentation.xml")])),
        part("ppt/presentation.xml", &format!("{XML_DECL}\n<p:presentation {P_NS}><p:notesMasterIdLst><p:notesMasterId r:id=\"rId10\"/></p:notesMasterIdLst><p:sldIdLst><p:sldId id=\"256\" r:id=\"rId2\"/><p:sldId id=\"257\" r:id=\"rId3\"/></p:sldIdLst><p:sldSz cx=\"9144000\" cy=\"6858000\"/><p:notesSz cx=\"6858000\" cy=\"9144000\"/></p:presentation>")),
        part(
            "ppt/_rels/presentation.xml.rels",
            &rels(&[("rId2", "slide", "slides/slide1.xml"), ("rId3", "slide", "slides/slide2.xml"), ("rId10", "notesMaster", "notesMasters/notesMaster1.xml")]),
        ),
        part("ppt/slides/slide1.xml", &slide1),
        part("ppt/slides/slide2.xml", &slide2),
        part(
            "ppt/slides/_rels/slide1.xml.rels",
            &rels(&[("rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"), ("rId2", "notesSlide", "../notesSlides/notesSlide1.xml"), ("rId3", "image", "../media/image1.png")]),
        ),
        part("ppt/slides/_rels/slide2.xml.rels", &rels(&[("rId1", "slideLayout", "../slideLayouts/slideLayout1.xml")])),
        part("ppt/slideLayouts/slideLayout1.xml", &layout),
        part("ppt/notesSlides/notesSlide1.xml", &notes1),
        part(
            "ppt/notesSlides/_rels/notesSlide1.xml.rels",
            &rels(&[("rId1", "notesMaster", "../notesMasters/notesMaster1.xml"), ("rId2", "slide", "../slides/slide1.xml")]),
        ),
        part("ppt/notesMasters/notesMaster1.xml", &notes_master),
        ("ppt/media/image1.png".to_string(), PNG.to_vec()),
    ]
}

pub fn pptx() -> Vec<u8> {
    zip_of(&pptx_parts())
}

/// The parts with one part's text rewritten by `f` (which must change it).
pub fn edit(parts: Parts, name: &str, f: impl Fn(&str) -> String) -> Parts {
    let mut found = false;
    let out = parts
        .into_iter()
        .map(|(n, d)| {
            if n == name {
                found = true;
                let before = String::from_utf8(d).unwrap();
                let after = f(&before);
                assert_ne!(before, after, "edit of {name} changed nothing");
                (n, after.into_bytes())
            } else {
                (n, d)
            }
        })
        .collect();
    assert!(found, "no part {name}");
    out
}

/// UTF-16LE bytes, with or without a byte order mark.
pub fn utf16le(s: &str, bom: bool) -> Vec<u8> {
    let mut v = if bom { vec![0xFF, 0xFE] } else { Vec::new() };
    v.extend(s.encode_utf16().flat_map(u16::to_le_bytes));
    v
}

/// Forge the central-directory compressed size of entry `name` so its data
/// runs to the end of entry `to`'s data (an overlap the ZIP writer would
/// never produce).
pub fn forge_overlap(mut bytes: Vec<u8>, name: &str, to: &str) -> Vec<u8> {
    let u16_at = |b: &[u8], i: usize| u16::from_le_bytes([b[i], b[i + 1]]) as usize;
    let u32_at =
        |b: &[u8], i: usize| u32::from_le_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]]) as usize;
    // Central directory records: (name, record offset, compressed size, local header offset).
    let mut records = Vec::new();
    let mut i = 0;
    while i + 46 <= bytes.len() {
        if u32_at(&bytes, i) == 0x0201_4b50 {
            let n = u16_at(&bytes, i + 28);
            let entry = String::from_utf8_lossy(&bytes[i + 46..i + 46 + n]).into_owned();
            records.push((entry, i, u32_at(&bytes, i + 20), u32_at(&bytes, i + 42)));
            i += 46;
        } else {
            i += 1;
        }
    }
    let data_start =
        |b: &[u8], local: usize| local + 30 + u16_at(b, local + 26) + u16_at(b, local + 28);
    let (_, rec, _, local) = records.iter().find(|r| r.0 == name).cloned().unwrap();
    let (_, _, to_size, to_local) = records.iter().find(|r| r.0 == to).cloned().unwrap();
    let start = data_start(&bytes, local);
    let end = data_start(&bytes, to_local) + to_size;
    let size = (end - start) as u32;
    bytes[rec + 20..rec + 24].copy_from_slice(&size.to_le_bytes());
    bytes
}
