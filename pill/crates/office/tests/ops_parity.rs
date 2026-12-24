//! Parity operations (Sheets / Docs / Slides): cell fonts and borders,
//! merges, column widths, row heights, frozen panes and deleting sheets;
//! run fonts and highlights, line spacing and indents, tables and rules;
//! preset shapes, stacking order, slide backgrounds, shape fonts and
//! alignment. Every one is lossless: untouched parts are copied raw and the
//! preservation check passes.

mod common;

use common::*;
use pill_office::{
    apply_patches, blank_docx, blank_pptx, blank_xlsx, inspect_capabilities, inspect_docx,
    inspect_pptx, inspect_xlsx, read_range, Alignment, OfficePatch, PatchError, SheetSelector,
};
use serde_json::json;

fn ops(v: serde_json::Value) -> Vec<OfficePatch> {
    serde_json::from_value(v).unwrap()
}

fn apply(before: &[u8], v: serde_json::Value) -> pill_office::PatchResult {
    let out = apply_patches(before, &ops(v)).unwrap();
    assert!(out.preservation.ok, "{:?}", out.preservation.issues);
    assert_raw_preserved(before, &out.bytes, &out.modified_parts, &out.removed_parts);
    out
}

fn fail(before: &[u8], v: serde_json::Value) -> PatchError {
    apply_patches(before, &ops(v)).unwrap_err()
}

fn assert_raw_preserved(before: &[u8], after: &[u8], touched: &[String], removed: &[String]) {
    for name in entry_names(before) {
        if touched.contains(&name) || removed.contains(&name) {
            continue;
        }
        assert_eq!(
            raw_entry(before, &name),
            raw_entry(after, &name),
            "{name} was not copied raw"
        );
    }
}

fn reason(err: PatchError) -> String {
    match err {
        PatchError::Unsupported { reason, .. }
        | PatchError::PreconditionFailed { reason, .. }
        | PatchError::InvalidPatch { reason, .. } => reason,
        other => panic!("expected a refusal, got {other:?}"),
    }
}

fn sheet(name: &str) -> SheetSelector {
    SheetSelector::Name(name.into())
}

// -- xlsx -------------------------------------------------------------------

#[test]
fn cell_font_family_size_and_borders_are_added_styles() {
    let before = blank_xlsx();
    let out = apply(
        &before,
        json!([
            { "op": "xlsx_set_cell_value", "sheet": { "index": 0 }, "cell": "A1", "value": { "type": "text", "value": "Head" } },
            { "op": "xlsx_set_cell_style", "sheet": { "index": 0 }, "range": "A1:B2", "style": {
                "font_family": "Arial", "font_size": 14, "bold": true,
                "border": { "color": "#ff0000" } } },
            { "op": "xlsx_set_cell_style", "sheet": { "index": 0 }, "range": "C3", "style": {
                "border": { "top": true, "bottom": false, "style": "medium" } } },
        ]),
    );
    let styles = entry_text(&out.bytes, "xl/styles.xml");
    // The original font and border stay first and untouched.
    assert!(
        styles.contains(
            r#"<borders count="3"><border><left/><right/><top/><bottom/><diagonal/></border>"#
        ),
        "{styles}"
    );
    assert!(styles.contains(r#"<left style="thin"><color rgb="FFFF0000"/></left><right style="thin"><color rgb="FFFF0000"/></right><top style="thin"><color rgb="FFFF0000"/></top><bottom style="thin"><color rgb="FFFF0000"/></bottom><diagonal/>"#), "{styles}");
    assert!(
        styles.contains(
            r#"<border><left/><right/><top style="medium"/><bottom/><diagonal/></border>"#
        ),
        "{styles}"
    );
    assert!(styles.contains(r#"<font><b/><sz val="14"/><color rgb="FF000000"/><name val="Arial"/><family val="2"/></font>"#), "{styles}");
    assert!(styles.contains(r#"applyBorder="1""#));

    let snap = read_range(&out.bytes, &SheetSelector::Index(0), "A1:C3", 9).unwrap();
    let cells = &snap.cells;
    // One look per style, not a copy per cell: A1:B2 share one.
    assert_eq!(snap.styles.len(), 2, "{:?}", snap.styles);
    let look = |k: usize| snap.styles[&cells[k].style_index.unwrap()].clone();
    assert_eq!(cells[0].style_index, cells[4].style_index);
    let a1 = look(0);
    assert!(a1.bold);
    assert_eq!(a1.font_family.as_deref(), Some("Arial"));
    assert_eq!(a1.font_size, Some(14.0));
    let edge = a1.border.top.clone().unwrap();
    assert_eq!(
        (edge.style.as_str(), edge.color.as_deref()),
        ("thin", Some("FF0000"))
    );
    let c3 = look(8);
    assert_eq!(c3.border.top.unwrap().style, "medium");
    assert!(c3.border.bottom.is_none() && c3.border.left.is_none());
    assert_eq!(c3.font_family.as_deref(), Some("Calibri"));

    // Bad values are refused before anything is written.
    for style in [
        json!({ "font_size": 0 }),
        json!({ "font_family": " " }),
        json!({ "border": { "color": "red" } }),
    ] {
        let err = fail(
            &before,
            json!([{ "op": "xlsx_set_cell_style", "sheet": { "index": 0 }, "range": "A1", "style": style }]),
        );
        assert!(matches!(err, PatchError::InvalidPatch { .. }), "{err:?}");
    }
    // A size alone keeps the font's name.
    let sized = apply(
        &before,
        json!([{ "op": "xlsx_set_cell_style", "sheet": { "index": 0 }, "range": "A1", "style": { "font_size": 9.5 } }]),
    );
    assert!(entry_text(&sized.bytes, "xl/styles.xml").contains(r#"<font><sz val="9.5"/><color rgb="FF000000"/><name val="Calibri"/><family val="2"/></font>"#));
}

#[test]
fn merge_and_unmerge_cells() {
    let before = plain_xlsx();
    // The fixture holds one merge, A6:B6.
    let out = apply(
        &before,
        json!([{ "op": "xlsx_merge_cells", "sheet": { "name": "Sales" }, "range": "C7:D8" }]),
    );
    let s = entry_text(&out.bytes, "xl/worksheets/sheet1.xml");
    assert!(
        s.contains(
            r#"<mergeCells count="2"><mergeCell ref="A6:B6"/><mergeCell ref="C7:D8"/></mergeCells>"#
        ),
        "{s}"
    );
    let wb = inspect_xlsx(&out.bytes).unwrap();
    assert_eq!(wb.sheets[0].merged_ranges, vec!["A6:B6", "C7:D8"]);

    let err = fail(
        &before,
        json!([{ "op": "xlsx_merge_cells", "sheet": { "name": "Sales" }, "range": "B5:B7" }]),
    );
    assert!(
        matches!(&err, PatchError::PreconditionFailed { .. }),
        "{err:?}"
    );
    assert!(reason(err).contains("overlaps the merged cells A6:B6"));
    let err = fail(
        &before,
        json!([{ "op": "xlsx_merge_cells", "sheet": { "name": "Sales" }, "range": "C7" }]),
    );
    assert!(matches!(err, PatchError::InvalidPatch { .. }));

    // Unmerging by any overlapping range; the list goes when emptied.
    let out2 = apply(
        &out.bytes,
        json!([{ "op": "xlsx_unmerge_cells", "sheet": { "name": "Sales" }, "range": "B6" }]),
    );
    let s = entry_text(&out2.bytes, "xl/worksheets/sheet1.xml");
    assert!(
        s.contains(r#"<mergeCells count="1"><mergeCell ref="C7:D8"/></mergeCells>"#),
        "{s}"
    );
    let out3 = apply(
        &out2.bytes,
        json!([{ "op": "xlsx_unmerge_cells", "sheet": { "name": "Sales" }, "range": "A1:Z99" }]),
    );
    assert!(!entry_text(&out3.bytes, "xl/worksheets/sheet1.xml").contains("mergeCell"));
    let err = fail(
        &out3.bytes,
        json!([{ "op": "xlsx_unmerge_cells", "sheet": { "name": "Sales" }, "range": "A1:Z99" }]),
    );
    assert!(reason(err).contains("no merged cells"));

    // A sheet with none gets the list at its schema slot.
    let blank = apply(
        &blank_xlsx(),
        json!([{ "op": "xlsx_merge_cells", "sheet": { "index": 0 }, "range": "A1:C1" }]),
    );
    let s = entry_text(&blank.bytes, "xl/worksheets/sheet1.xml");
    assert!(
        s.contains(
            r#"<sheetData/><mergeCells count="1"><mergeCell ref="A1:C1"/></mergeCells><pageMargins"#
        ),
        "{s}"
    );

    // Cells in a table cannot merge.
    let parts = edit(
        xlsx_parts(&XlsxOpts {
            chart: false,
            ..XlsxOpts::default()
        }),
        "xl/worksheets/sheet1.xml",
        |s| {
            s.replace(
                "</worksheet>",
                r#"<tableParts count="1"><tablePart r:id="rId9"/></tableParts></worksheet>"#,
            )
        },
    );
    let mut parts = parts;
    parts.push(part("xl/worksheets/_rels/sheet1.xml.rels", r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/table" Target="../tables/table1.xml"/></Relationships>"#));
    parts.push(part("xl/tables/table1.xml", r#"<table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" id="1" name="T" displayName="T" ref="A1:B4"><tableColumns count="2"><tableColumn id="1" name="Region"/><tableColumn id="2" name="Amount"/></tableColumns></table>"#));
    let err = fail(
        &zip_of(&parts),
        json!([{ "op": "xlsx_merge_cells", "sheet": { "name": "Sales" }, "range": "B4:C4" }]),
    );
    assert!(reason(err).contains("table T"));
}

#[test]
fn column_widths_split_spans_and_row_heights() {
    let parts = edit(
        xlsx_parts(&XlsxOpts {
            chart: false,
            ..XlsxOpts::default()
        }),
        "xl/worksheets/sheet1.xml",
        |s| {
            s.replace("<sheetData>", r#"<cols><col min="1" max="5" width="9" style="1" customWidth="1"/></cols><sheetData>"#)
        },
    );
    let before = zip_of(&parts);
    let out = apply(
        &before,
        json!([
            { "op": "xlsx_set_col_width", "sheet": { "name": "Sales" }, "col": "C", "width": 30 },
            { "op": "xlsx_set_col_width", "sheet": { "name": "Sales" }, "col": "H", "width": 12.5 },
            { "op": "xlsx_set_row_height", "sheet": { "name": "Sales" }, "row": 2, "height": 30 },
            { "op": "xlsx_set_row_height", "sheet": { "name": "Sales" }, "row": 9, "height": 18.75 },
        ]),
    );
    let s = entry_text(&out.bytes, "xl/worksheets/sheet1.xml");
    assert!(s.contains(r#"<cols><col min="1" max="2" width="9" style="1" customWidth="1"/><col min="3" max="3" width="30" style="1" customWidth="1"/><col min="4" max="5" width="9" style="1" customWidth="1"/><col min="8" max="8" width="12.5" customWidth="1"/></cols>"#), "{s}");
    assert!(
        s.contains(r#"<row r="2" spans="1:3" x14ac:dyDescent="0.25" ht="30" customHeight="1">"#),
        "{s}"
    );
    assert!(
        s.contains(r#"</row><row r="9" ht="18.75" customHeight="1"/></sheetData>"#),
        "{s}"
    );
    let wb = inspect_xlsx(&out.bytes).unwrap();
    let widths: Vec<(u32, u32, f64)> = wb.sheets[0]
        .col_widths
        .iter()
        .map(|c| (c.min, c.max, c.width))
        .collect();
    assert_eq!(
        widths,
        vec![(1, 2, 9.0), (3, 3, 30.0), (4, 5, 9.0), (8, 8, 12.5)]
    );
    let heights: Vec<(u32, f64)> = wb.sheets[0]
        .row_heights
        .iter()
        .map(|r| (r.row, r.height))
        .collect();
    assert_eq!(heights, vec![(2, 30.0), (9, 18.75)]);
    // Values never move.
    assert_eq!(
        read_range(&out.bytes, &sheet("Sales"), "B2", 1)
            .unwrap()
            .cells[0]
            .value,
        read_range(&before, &sheet("Sales"), "B2", 1).unwrap().cells[0].value
    );

    // A sheet without columns gets them before its data.
    let blank = apply(
        &blank_xlsx(),
        json!([{ "op": "xlsx_set_col_width", "sheet": { "index": 0 }, "col": "B", "width": 20 }]),
    );
    assert!(entry_text(&blank.bytes, "xl/worksheets/sheet1.xml").contains(r#"<sheetFormatPr defaultRowHeight="15"/><cols><col min="2" max="2" width="20" customWidth="1"/></cols><sheetData/>"#));
    for bad in [
        json!({ "op": "xlsx_set_col_width", "sheet": { "index": 0 }, "col": "B", "width": 0 }),
        json!({ "op": "xlsx_set_col_width", "sheet": { "index": 0 }, "col": "B", "width": 256 }),
        json!({ "op": "xlsx_set_col_width", "sheet": { "index": 0 }, "col": "1", "width": 3 }),
        json!({ "op": "xlsx_set_row_height", "sheet": { "index": 0 }, "row": 0, "height": 3 }),
        json!({ "op": "xlsx_set_row_height", "sheet": { "index": 0 }, "row": 3, "height": 410 }),
    ] {
        assert!(matches!(
            fail(&blank_xlsx(), json!([bad])),
            PatchError::InvalidPatch { .. }
        ));
    }
}

#[test]
fn freeze_and_unfreeze_panes() {
    let before = blank_xlsx();
    let out = apply(
        &before,
        json!([{ "op": "xlsx_set_freeze_panes", "sheet": { "index": 0 }, "rows": 1, "cols": 0 }]),
    );
    let s = entry_text(&out.bytes, "xl/worksheets/sheet1.xml");
    assert!(s.contains(r#"<sheetView tabSelected="1" workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView>"#), "{s}");
    let fp = inspect_xlsx(&out.bytes).unwrap().sheets[0]
        .freeze_panes
        .unwrap();
    assert_eq!((fp.rows, fp.cols), (1, 0));

    // Re-freezing replaces the pane and drops selections of panes gone.
    let with_sel = apply_patches(&out.bytes, &ops(json!([{ "op": "xlsx_set_freeze_panes", "sheet": { "index": 0 }, "rows": 2, "cols": 1 }]))).unwrap();
    let s = entry_text(&with_sel.bytes, "xl/worksheets/sheet1.xml");
    assert!(s.contains(r#"<pane xSplit="1" ySplit="2" topLeftCell="B3" activePane="bottomRight" state="frozen"/></sheetView>"#), "{s}");
    let fp = inspect_xlsx(&with_sel.bytes).unwrap().sheets[0]
        .freeze_panes
        .unwrap();
    assert_eq!((fp.rows, fp.cols), (2, 1));

    let cleared = apply(
        &with_sel.bytes,
        json!([{ "op": "xlsx_set_freeze_panes", "sheet": { "index": 0 }, "rows": 0, "cols": 0 }]),
    );
    let s = entry_text(&cleared.bytes, "xl/worksheets/sheet1.xml");
    assert!(
        s.contains(r#"<sheetView tabSelected="1" workbookViewId="0"/>"#),
        "{s}"
    );
    assert!(inspect_xlsx(&cleared.bytes).unwrap().sheets[0]
        .freeze_panes
        .is_none());

    // A sheet without views gets them after its dimension; a selection on a
    // stale pane goes, the top-left one stays.
    let parts = edit(
        xlsx_parts(&XlsxOpts {
            chart: false,
            ..XlsxOpts::default()
        }),
        "xl/worksheets/sheet1.xml",
        |s| {
            s.replace(r#"<sheetView workbookViewId="0"/>"#, r#"<sheetView workbookViewId="0"><pane xSplit="2" ySplit="2" topLeftCell="C3" activePane="bottomRight" state="frozen"/><selection pane="topRight"/><selection pane="bottomRight" activeCell="D4" sqref="D4"/><selection activeCell="A1" sqref="A1"/></sheetView>"#)
        },
    );
    let out = apply(
        &zip_of(&parts),
        json!([
            { "op": "xlsx_set_freeze_panes", "sheet": { "name": "Sales" }, "rows": 0, "cols": 3 },
            { "op": "xlsx_set_freeze_panes", "sheet": { "name": "Summary" }, "rows": 4, "cols": 0 },
        ]),
    );
    let s = entry_text(&out.bytes, "xl/worksheets/sheet1.xml");
    assert!(s.contains(r#"<sheetView workbookViewId="0"><pane xSplit="3" topLeftCell="D1" activePane="topRight" state="frozen"/><selection activeCell="A1" sqref="A1"/></sheetView>"#), "{s}");
    let s2 = entry_text(&out.bytes, "xl/worksheets/sheet2.xml");
    assert!(s2.contains(r#"<dimension ref="A1:A3"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="4" topLeftCell="A5" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetData>"#), "{s2}");
}

#[test]
fn delete_sheet_removes_its_parts_and_keeps_the_rest() {
    // Summary (hidden) refers to Sales; nothing refers to Summary.
    let before = plain_xlsx();
    let out = apply(
        &before,
        json!([{ "op": "xlsx_delete_sheet", "sheet": { "name": "Summary" } }]),
    );
    assert_eq!(
        out.removed_parts,
        vec!["xl/calcChain.xml", "xl/worksheets/sheet2.xml"]
    );
    let wb = inspect_xlsx(&out.bytes).unwrap();
    assert_eq!(wb.sheets.len(), 1);
    assert_eq!(wb.sheets[0].name, "Sales");
    assert!(!entry_text(&out.bytes, "[Content_Types].xml").contains("sheet2.xml"));
    assert!(!entry_text(&out.bytes, "xl/_rels/workbook.xml.rels").contains("sheet2.xml"));

    // The last visible sheet and the last sheet stay.
    let err = fail(
        &before,
        json!([{ "op": "xlsx_delete_sheet", "sheet": { "name": "Sales" } }]),
    );
    assert!(reason(err).contains("last visible sheet"));
    let err = fail(
        &out.bytes,
        json!([{ "op": "xlsx_delete_sheet", "sheet": { "index": 0 } }]),
    );
    assert!(matches!(err, PatchError::InvalidPatch { .. }));
    // Sales is referred to by Summary's formulas.
    let shown = zip_of(&edit(
        xlsx_parts(&XlsxOpts {
            chart: false,
            ..XlsxOpts::default()
        }),
        "xl/workbook.xml",
        |s| s.replace(r#" state="hidden""#, ""),
    ));
    let err = fail(
        &shown,
        json!([{ "op": "xlsx_delete_sheet", "sheet": { "name": "Sales" } }]),
    );
    assert!(reason(err).contains("refers to the sheet"));

    // A sheet with a chart takes its drawing and chart along; local names
    // go, later ones shift, and the active tab follows.
    let parts = edit(xlsx_parts(&XlsxOpts::default()), "xl/workbook.xml", |s| {
        s.replace(r#" state="hidden""#, "")
            .replace("<workbookView/>", r#"<workbookView activeTab="0"/>"#)
            .replace(
                r#"<definedName name="Total">Sales!$B$4</definedName>"#,
                r#"<definedName name="_xlnm.Print_Area" localSheetId="0">Sales!$A$1:$C$5</definedName><definedName name="Local" localSheetId="1">Summary!$A$1</definedName>"#,
            )
    });
    let parts = edit(parts, "xl/worksheets/sheet2.xml", |s| {
        s.replace("Sales!B4*2", "1+1")
            .replace("'Sales'!B2+\"Sales!B2\"", "2")
            .replace(r#" location="Sales!A1""#, "")
    });
    let before = zip_of(&parts);
    let out = apply(
        &before,
        json!([{ "op": "xlsx_delete_sheet", "sheet": { "name": "Sales" } }]),
    );
    for gone in [
        "xl/worksheets/sheet1.xml",
        "xl/worksheets/_rels/sheet1.xml.rels",
        "xl/drawings/drawing1.xml",
        "xl/drawings/_rels/drawing1.xml.rels",
        "xl/charts/chart1.xml",
    ] {
        assert!(
            out.removed_parts.iter().any(|p| p == gone),
            "{gone} stayed: {:?}",
            out.removed_parts
        );
    }
    let ct = entry_text(&out.bytes, "[Content_Types].xml");
    assert!(
        !ct.contains("drawing1") && !ct.contains("chart1") && !ct.contains("sheet1.xml"),
        "{ct}"
    );
    let w = entry_text(&out.bytes, "xl/workbook.xml");
    assert!(w.contains(r#"<definedNames><definedName name="Local" localSheetId="0">Summary!$A$1</definedName></definedNames>"#), "{w}");
    assert!(w.contains(r#"<workbookView activeTab="0"/>"#), "{w}");
    assert_eq!(inspect_xlsx(&out.bytes).unwrap().sheets[0].name, "Summary");

    // A sheet added and deleted in one batch leaves nothing behind.
    let out = apply(
        &blank_xlsx(),
        json!([
            { "op": "xlsx_add_sheet", "name": "Scratch" },
            { "op": "xlsx_delete_sheet", "sheet": { "name": "Scratch" } },
        ]),
    );
    assert!(out.added_parts.is_empty(), "{:?}", out.added_parts);
    assert_eq!(inspect_xlsx(&out.bytes).unwrap().sheets.len(), 1);
}

// -- docx -------------------------------------------------------------------

#[test]
fn run_font_and_highlight() {
    let before = docx(false);
    // Block 1: bold "Revenue grew " + plain "12%.".
    let out = apply(
        &before,
        json!([
            { "op": "docx_set_run_format", "block_index": 1, "start": 0, "end": 7, "format": { "font_family": "Georgia", "highlight_color": "YELLOW" } },
            { "op": "docx_set_run_format", "block_index": 1, "start": 13, "end": 17, "format": { "highlight_color": "#a1b2c3" } },
        ]),
    );
    let doc = entry_text(&out.bytes, "word/document.xml");
    assert!(doc.contains(r#"<w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia" w:cs="Georgia"/><w:b/><w:highlight w:val="yellow"/></w:rPr><w:t>Revenue</w:t>"#), "{doc}");
    assert!(
        doc.contains(
            r#"<w:rPr><w:shd w:val="clear" w:color="auto" w:fill="A1B2C3"/></w:rPr><w:t>12%.</w:t>"#
        ),
        "{doc}"
    );
    let b = &inspect_docx(&out.bytes).unwrap().blocks[1];
    assert_eq!(b.text, "Revenue grew 12%.");
    let runs = &b.format.as_ref().unwrap().runs;
    assert_eq!((runs[0].start, runs[0].end), (0, 7));
    assert_eq!(runs[0].format.font_family.as_deref(), Some("Georgia"));
    assert_eq!(runs[0].format.highlight_color.as_deref(), Some("yellow"));
    assert_eq!(runs[0].format.bold, Some(true));
    let last = runs.last().unwrap();
    assert_eq!(
        (last.start, last.end, last.format.highlight_color.as_deref()),
        (13, 17, Some("A1B2C3"))
    );

    // "none" clears both kinds of highlight.
    let cleared = apply(
        &out.bytes,
        json!([{ "op": "docx_set_run_format", "block_index": 1, "format": { "highlight_color": "none" } }]),
    );
    let doc = entry_text(&cleared.bytes, "word/document.xml");
    assert!(
        !doc.contains("w:highlight") && !doc.contains("w:shd"),
        "{doc}"
    );
    let err = fail(
        &before,
        json!([{ "op": "docx_set_run_format", "block_index": 1, "format": { "highlight_color": "teal" } }]),
    );
    assert!(matches!(err, PatchError::InvalidPatch { .. }));
}

#[test]
fn line_spacing_and_indent_keep_other_spacing() {
    let parts = edit(docx_parts(false), "word/document.xml", |s| {
        s.replace(r#"<w:pPr><w:jc w:val="both"/></w:pPr>"#, r#"<w:pPr><w:spacing w:before="120" w:after="60"/><w:ind w:hanging="360" w:start="200"/><w:jc w:val="both"/></w:pPr>"#)
    });
    let before = zip_of(&parts);
    let out = apply(
        &before,
        json!([
            { "op": "docx_set_paragraph_style", "block_index": 1, "line_spacing": 1.5, "indent_left_pt": 36 },
            { "op": "docx_set_paragraph_style", "block_index": 2, "line_spacing": 2, "indent_left_pt": 18.5 },
        ]),
    );
    let doc = entry_text(&out.bytes, "word/document.xml");
    assert!(doc.contains(r#"<w:pPr><w:spacing w:before="120" w:after="60" w:line="360" w:lineRule="auto"/><w:ind w:hanging="360" w:left="720"/><w:jc w:val="both"/></w:pPr>"#), "{doc}");
    assert!(doc.contains(r#"<w:pPr><w:pStyle w:val="Heading2"/><w:spacing w:line="480" w:lineRule="auto"/><w:ind w:left="370"/></w:pPr>"#), "{doc}");
    let blocks = inspect_docx(&out.bytes).unwrap().blocks;
    let f = blocks[1].format.clone().unwrap();
    assert_eq!(
        (f.alignment, f.line_spacing, f.indent_left_pt),
        (Some(Alignment::Justify), Some(1.5), Some(36.0))
    );
    assert_eq!(blocks[2].format.as_ref().unwrap().line_spacing, Some(2.0));
    for bad in [
        json!({ "line_spacing": 0.2 }),
        json!({ "indent_left_pt": 5000 }),
    ] {
        let mut op = json!({ "op": "docx_set_paragraph_style", "block_index": 1 });
        op.as_object_mut()
            .unwrap()
            .extend(bad.as_object().unwrap().clone());
        assert!(matches!(
            fail(&before, json!([op])),
            PatchError::InvalidPatch { .. }
        ));
    }
}

#[test]
fn insert_table_with_headers_then_edit_rows_and_columns() {
    let before = blank_docx();
    let out = apply(
        &before,
        json!([
            { "op": "docx_insert_table", "after_block": 0, "rows": 3, "cols": 2, "headers": ["Name", "الكمية"] },
        ]),
    );
    let doc = entry_text(&out.bytes, "word/document.xml");
    // A4 less one-inch margins, halved.
    assert!(doc.contains(r#"<w:tblGrid><w:gridCol w:w="4513"/><w:gridCol w:w="4513"/></w:tblGrid><w:tr><w:trPr><w:tblHeader/></w:trPr>"#), "{doc}");
    assert!(doc.contains(r#"<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:rPr><w:b/><w:bCs/><w:rtl/></w:rPr><w:t>الكمية</w:t></w:r></w:p>"#), "{doc}");
    let summary = inspect_docx(&out.bytes).unwrap();
    // The table may not end the document: a paragraph follows it.
    assert_eq!(summary.blocks.len(), 3);
    assert_eq!(
        (
            summary.tables[0].block_index,
            summary.tables[0].rows,
            summary.tables[0].cols
        ),
        (1, 3, 2)
    );
    assert_eq!(summary.tables[0].preview[0], vec!["Name", "الكمية"]);

    // Rows and columns, in one batch: a body row, a header row stays a
    // header only above the body.
    let edited = apply(
        &out.bytes,
        json!([
            { "op": "docx_set_table_cell_text", "block_index": 1, "row": 1, "col": 0, "expect_text": "", "new_text": "Pens" },
            { "op": "docx_insert_table_row", "block_index": 1, "at_row": 1 },
            { "op": "docx_insert_table_row", "block_index": 1, "at_row": 4 },
            { "op": "docx_delete_table_row", "block_index": 1, "row": 3 },
            { "op": "docx_insert_table_col", "block_index": 1, "at_col": 1 },
            { "op": "docx_delete_table_col", "block_index": 1, "col": 0 },
        ]),
    );
    let t = &inspect_docx(&edited.bytes).unwrap().tables[0];
    assert_eq!((t.rows, t.cols), (4, 2));
    assert_eq!(t.preview[0], vec!["", "الكمية"]);
    assert_eq!(t.preview[2], vec!["", ""]);
    let doc = entry_text(&edited.bytes, "word/document.xml");
    assert_eq!(doc.matches("<w:tblHeader/>").count(), 1, "{doc}");
    // The columns still fill the text width exactly.
    assert!(
        doc.contains(r#"<w:tblGrid><w:gridCol w:w="4514"/><w:gridCol w:w="4512"/></w:tblGrid>"#),
        "{doc}"
    );
    assert!(!doc.contains("Pens"));

    // Inserting a column scales the others: 3 columns of a third each.
    let third = apply(
        &out.bytes,
        json!([{ "op": "docx_insert_table_col", "block_index": 1, "at_col": 2 }]),
    );
    let doc = entry_text(&third.bytes, "word/document.xml");
    assert!(
        doc.contains(r#"<w:gridCol w:w="3009"/><w:gridCol w:w="3008"/><w:gridCol w:w="3009"/>"#),
        "{doc}"
    );
    assert_eq!(
        doc.matches(r#"<w:tcW w:w="3009" w:type="dxa"/>"#).count(),
        6,
        "{doc}"
    );
    assert_eq!(
        doc.matches(r#"<w:tcW w:w="3008" w:type="dxa"/>"#).count(),
        3,
        "{doc}"
    );

    // Refusals: the only row or column, a paragraph, out of range.
    let one = apply(
        &before,
        json!([{ "op": "docx_insert_table", "rows": 1, "cols": 1 }]),
    );
    let t = inspect_docx(&one.bytes).unwrap().tables[0].block_index;
    assert!(matches!(
        fail(
            &one.bytes,
            json!([{ "op": "docx_delete_table_row", "block_index": t, "row": 0 }])
        ),
        PatchError::InvalidPatch { .. }
    ));
    assert!(matches!(
        fail(
            &one.bytes,
            json!([{ "op": "docx_delete_table_col", "block_index": t, "col": 0 }])
        ),
        PatchError::InvalidPatch { .. }
    ));
    assert!(matches!(
        fail(
            &out.bytes,
            json!([{ "op": "docx_insert_table_row", "block_index": 0, "at_row": 0 }])
        ),
        PatchError::PreconditionFailed { .. }
    ));
    assert!(matches!(
        fail(
            &out.bytes,
            json!([{ "op": "docx_insert_table_row", "block_index": 1, "at_row": 9 }])
        ),
        PatchError::PreconditionFailed { .. }
    ));
    assert!(matches!(
        fail(
            &before,
            json!([{ "op": "docx_insert_table", "rows": 0, "cols": 2 }])
        ),
        PatchError::InvalidPatch { .. }
    ));
    assert!(matches!(
        fail(
            &before,
            json!([{ "op": "docx_insert_table", "rows": 1, "cols": 64 }])
        ),
        PatchError::InvalidPatch { .. }
    ));
    assert!(matches!(
        fail(
            &before,
            json!([{ "op": "docx_insert_table", "rows": 1, "cols": 1, "headers": ["a", "b"] }])
        ),
        PatchError::InvalidPatch { .. }
    ));
}

#[test]
fn tables_next_to_tables_are_kept_apart() {
    let before = blank_docx();
    let one = apply(
        &before,
        json!([{ "op": "docx_insert_table", "rows": 1, "cols": 1 }]),
    );
    // [table, p (blank's), ...]: a second table right after the first.
    let blocks = inspect_docx(&one.bytes).unwrap().blocks.len();
    let two = apply(
        &one.bytes,
        json!([{ "op": "docx_insert_table", "after_block": 0, "rows": 1, "cols": 1 }]),
    );
    let s = inspect_docx(&two.bytes).unwrap();
    assert_eq!(s.blocks.len(), blocks + 2);
    let kinds: Vec<_> = s.blocks.iter().map(|b| format!("{:?}", b.kind)).collect();
    assert_eq!(&kinds[..3], ["Table", "Paragraph", "Table"]);
}

#[test]
fn table_rows_in_a_table_without_a_grid_and_refusals() {
    let before = docx(false);
    // Block 4 is a 2×2 table without a grid: rows work, columns do not.
    let out = apply(
        &before,
        json!([
            { "op": "docx_insert_table_row", "block_index": 4, "at_row": 2 },
            { "op": "docx_delete_table_row", "block_index": 4, "row": 0 },
        ]),
    );
    let t = &inspect_docx(&out.bytes).unwrap().tables[0];
    assert_eq!(t.preview, vec![vec!["Q2", "12"], vec!["", ""]]);
    let err = fail(
        &before,
        json!([{ "op": "docx_insert_table_col", "block_index": 4, "at_col": 0 }]),
    );
    assert!(reason(err).contains("uneven"));
    // A row holding one end of a bookmark stays.
    let parts = edit(docx_parts(false), "word/document.xml", |s| {
        s.replacen(
            "<w:tc><w:p><w:r><w:t>Q1</w:t>",
            r#"<w:tc><w:p><w:bookmarkStart w:id="9" w:name="b"/><w:r><w:t>Q1</w:t>"#,
            1,
        )
    });
    let err = fail(
        &zip_of(&parts),
        json!([{ "op": "docx_delete_table_row", "block_index": 4, "row": 0 }]),
    );
    assert!(reason(err).contains("bookmark"));
}

#[test]
fn horizontal_rule() {
    let before = docx(false);
    let out = apply(
        &before,
        json!([
            { "op": "docx_insert_horizontal_rule", "after_block": 1 },
            { "op": "docx_insert_horizontal_rule" },
        ]),
    );
    let blocks = inspect_docx(&out.bytes).unwrap().blocks;
    assert!(blocks[0].format.as_ref().unwrap().horizontal_rule);
    assert!(blocks[3].format.as_ref().unwrap().horizontal_rule);
    assert_eq!(blocks[2].text, "Revenue grew 12%.");
    assert!(entry_text(&out.bytes, "word/document.xml").contains(r#"<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="auto"/></w:pBdr></w:pPr></w:p>"#));
    let err = fail(
        &before,
        json!([{ "op": "docx_insert_horizontal_rule", "expected_hash": "00" }]),
    );
    assert!(matches!(err, PatchError::InvalidPatch { .. }));
}

// -- pptx -------------------------------------------------------------------

#[test]
fn add_preset_shapes() {
    let before = pptx();
    let out = apply(
        &before,
        json!([
            { "op": "pptx_add_shape", "slide_index": 1, "preset": "round_rect", "x": 100, "y": 200, "cx": 3000000, "cy": 1000000,
              "fill": "#1f4e79", "outline_color": "none", "text": "Step 1" },
            { "op": "pptx_add_shape", "slide_index": 1, "preset": "ellipse", "x": 0, "y": 0, "cx": 10, "cy": 10, "outline_width_pt": 2, "name": "Dot" },
            { "op": "pptx_add_shape", "slide_index": 1, "preset": "line", "x": 0, "y": 0, "cx": 1000, "cy": 0, "outline_color": "FF0000" },
            { "op": "pptx_add_shape", "slide_index": 1, "preset": "right_arrow", "x": 0, "y": 0, "cx": 1000, "cy": 500, "text": "שלום" },
            { "op": "pptx_replace_shape_text", "slide_index": 1, "shape": { "id": 2 }, "expect_text": "Numbers", "new_text": "Plan" },
        ]),
    );
    let deck = inspect_pptx(&out.bytes).unwrap();
    let shapes = &deck.slides[1].shapes;
    assert_eq!(shapes.len(), 7);
    let new: Vec<_> = shapes[3..]
        .iter()
        .map(|s| {
            (
                s.shape_id,
                s.name.clone().unwrap(),
                s.preset.clone().unwrap(),
                s.fill.clone(),
                s.text.clone(),
            )
        })
        .collect();
    assert_eq!(
        new[0],
        (
            Some(5),
            "Rounded Rectangle 4".into(),
            "roundRect".into(),
            Some("1F4E79".into()),
            "Step 1".into()
        )
    );
    assert_eq!(
        new[1],
        (Some(6), "Dot".into(), "ellipse".into(), None, "".into())
    );
    assert_eq!(new[2].2, "line");
    assert_eq!(
        (new[3].2.as_str(), new[3].4.as_str()),
        ("rightArrow", "שלום")
    );
    assert_eq!(deck.slides[1].title.as_deref(), Some("Plan"));
    let slide = entry_text(&out.bytes, "ppt/slides/slide2.xml");
    assert!(slide.contains(r#"<a:solidFill><a:srgbClr val="1F4E79"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr><p:style>"#), "{slide}");
    assert!(slide.contains(r#"<a:ln w="25400"/>"#), "{slide}");
    assert!(
        slide.contains(
            r#"<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="7" name="Straight Connector 6"/><p:cNvCxnSpPr/>"#
        ),
        "{slide}"
    );
    assert!(slide.contains(r#"<a:pPr algn="ctr" rtl="1"/>"#), "{slide}");

    for bad in [
        json!({ "op": "pptx_add_shape", "slide_index": 0, "preset": "line", "x": 0, "y": 0, "cx": 1, "cy": 1, "text": "x" }),
        json!({ "op": "pptx_add_shape", "slide_index": 0, "preset": "line", "x": 0, "y": 0, "cx": 1, "cy": 1, "fill": "FF0000" }),
        json!({ "op": "pptx_add_shape", "slide_index": 0, "preset": "rect", "x": 0, "y": 0, "cx": -1, "cy": 1 }),
        json!({ "op": "pptx_add_shape", "slide_index": 0, "preset": "rect", "x": 0, "y": 0, "cx": 1, "cy": 1, "outline_width_pt": -1 }),
        json!({ "op": "pptx_add_shape", "slide_index": 0, "preset": "rect", "x": 0, "y": 0, "cx": 1, "cy": 1, "fill": "blue" }),
    ] {
        assert!(matches!(
            fail(&before, json!([bad])),
            PatchError::InvalidPatch { .. }
        ));
    }
    assert!(serde_json::from_value::<OfficePatch>(json!({ "op": "pptx_add_shape", "slide_index": 0, "preset": "star", "x": 0, "y": 0, "cx": 1, "cy": 1 })).is_err());
    // A blank deck's slide takes a shape too.
    let blank = apply(
        &blank_pptx(),
        json!([{ "op": "pptx_add_shape", "slide_index": 0, "preset": "rect", "x": 0, "y": 0, "cx": 914400, "cy": 914400, "text": "Hi" }]),
    );
    assert_eq!(
        inspect_pptx(&blank.bytes).unwrap().slides[0]
            .shapes
            .last()
            .unwrap()
            .text,
        "Hi"
    );
}

#[test]
fn reorder_shapes_in_the_stack() {
    let before = pptx();
    let ids = |bytes: &[u8]| -> Vec<u32> {
        inspect_pptx(bytes).unwrap().slides[1]
            .shapes
            .iter()
            .map(|s| s.shape_id.unwrap())
            .collect()
    };
    assert_eq!(ids(&before), vec![2, 3, 4]);
    let out = apply(
        &before,
        json!([{ "op": "pptx_reorder_shape", "slide_index": 1, "shape": { "id": 4 }, "order": "back" }]),
    );
    assert_eq!(ids(&out.bytes), vec![4, 2, 3]);
    let out = apply(
        &before,
        json!([{ "op": "pptx_reorder_shape", "slide_index": 1, "shape": { "index": 0 }, "order": "front" }]),
    );
    assert_eq!(ids(&out.bytes), vec![3, 4, 2]);
    // Steps, then a text edit by id: the collateral check follows the moves.
    let out = apply(
        &before,
        json!([
            { "op": "pptx_reorder_shape", "slide_index": 1, "shape": { "id": 2 }, "order": "forward" },
            { "op": "pptx_reorder_shape", "slide_index": 1, "shape": { "id": 4 }, "order": "backward" },
            { "op": "pptx_replace_shape_text", "slide_index": 1, "shape": { "id": 3 }, "expect_text": "Overlapping box", "new_text": "Moved" },
        ]),
    );
    assert_eq!(ids(&out.bytes), vec![3, 4, 2]);
    let slide = entry_text(&out.bytes, "ppt/slides/slide2.xml");
    assert!(
        slide.contains(r#"<p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="3""#),
        "{slide}"
    );
    // Already at the front: nothing to do.
    let same = apply_patches(&before, &ops(json!([{ "op": "pptx_reorder_shape", "slide_index": 1, "shape": { "id": 4 }, "order": "front" }]))).unwrap();
    assert!(same.modified_parts.is_empty());
    assert!(serde_json::from_value::<OfficePatch>(json!({ "op": "pptx_reorder_shape", "slide_index": 1, "shape": { "id": 4 }, "order": "top" })).is_err());
}

#[test]
fn slide_background_set_and_cleared() {
    let before = pptx();
    let out = apply(
        &before,
        json!([{ "op": "pptx_set_slide_background", "slide_index": 0, "slide_id": 256, "color": "#0a0b0c" }]),
    );
    let slide = entry_text(&out.bytes, "ppt/slides/slide1.xml");
    assert!(slide.contains(r#"<p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="0A0B0C"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree>"#), "{slide}");
    assert_eq!(
        inspect_pptx(&out.bytes).unwrap().slides[0]
            .background
            .as_deref(),
        Some("0A0B0C")
    );
    let again = apply(
        &out.bytes,
        json!([{ "op": "pptx_set_slide_background", "slide_index": 0, "color": "FFFFFF" }]),
    );
    assert_eq!(
        entry_text(&again.bytes, "ppt/slides/slide1.xml")
            .matches("<p:bg>")
            .count(),
        1
    );
    let cleared = apply(
        &again.bytes,
        json!([{ "op": "pptx_set_slide_background", "slide_index": 0, "color": "none" }]),
    );
    assert_eq!(
        entry_text(&cleared.bytes, "ppt/slides/slide1.xml"),
        entry_text(&before, "ppt/slides/slide1.xml")
    );
    assert!(inspect_pptx(&cleared.bytes).unwrap().slides[0]
        .background
        .is_none());
    let err = fail(
        &before,
        json!([{ "op": "pptx_set_slide_background", "slide_index": 0, "slide_id": 999, "color": "FFFFFF" }]),
    );
    assert!(matches!(err, PatchError::PreconditionFailed { .. }));
}

#[test]
fn shape_font_alignment_and_text_highlight() {
    let before = pptx();
    let out = apply(
        &before,
        json!([
            { "op": "pptx_set_shape_style", "slide_index": 0, "shape": { "id": 3 }, "style": {
                "font_family": "Georgia", "alignment": "center", "text": { "highlight_color": "yellow" } } },
        ]),
    );
    let slide = entry_text(&out.bytes, "ppt/slides/slide1.xml");
    assert_eq!(
        slide.matches(r#"<a:pPr algn="ctr"/>"#).count(),
        2,
        "{slide}"
    );
    assert!(slide.contains(r#"<a:rPr lang="en-US" sz="2400" b="1"><a:highlight><a:srgbClr val="FFFF00"/></a:highlight><a:latin typeface="Georgia"/></a:rPr>"#), "{slide}");
    // The title keeps its look.
    assert!(
        slide.contains(
            r#"<a:pPr algn="l"/><a:r><a:rPr lang="en-US" sz="2400" b="1"/><a:t>Welcome</a:t>"#
        ),
        "{slide}"
    );
    // A picture has no text frame.
    let err = fail(
        &before,
        json!([{ "op": "pptx_set_shape_style", "slide_index": 0, "shape": { "id": 4 }, "style": { "alignment": "right" } }]),
    );
    assert!(matches!(err, PatchError::Unsupported { .. }), "{err:?}");
}

// -- every format -------------------------------------------------------------

#[test]
fn capabilities_list_the_new_operations_and_unknown_fields_are_refused() {
    let x = inspect_capabilities(&blank_xlsx()).unwrap().operations;
    for op in [
        "xlsx_merge_cells",
        "xlsx_unmerge_cells",
        "xlsx_set_col_width",
        "xlsx_set_row_height",
        "xlsx_set_freeze_panes",
        "xlsx_delete_sheet",
    ] {
        assert!(x.iter().any(|o| o == op), "{op}");
    }
    let d = inspect_capabilities(&blank_docx()).unwrap().operations;
    for op in [
        "docx_insert_table",
        "docx_insert_table_row",
        "docx_delete_table_row",
        "docx_insert_table_col",
        "docx_delete_table_col",
        "docx_insert_horizontal_rule",
    ] {
        assert!(d.iter().any(|o| o == op), "{op}");
    }
    let p = inspect_capabilities(&blank_pptx()).unwrap().operations;
    for op in [
        "pptx_add_shape",
        "pptx_reorder_shape",
        "pptx_set_slide_background",
    ] {
        assert!(p.iter().any(|o| o == op), "{op}");
    }
    for bad in [
        json!({ "op": "xlsx_merge_cells", "sheet": { "index": 0 }, "range": "A1:B1", "expected_hsh": "x" }),
        json!({ "op": "xlsx_set_cell_style", "sheet": { "index": 0 }, "range": "A1", "style": { "border": { "diagonal": true } } }),
        json!({ "op": "docx_insert_table", "rows": 1, "cols": 1, "header": ["a"] }),
        json!({ "op": "pptx_set_slide_background", "slide_index": 0, "colour": "FFFFFF" }),
    ] {
        assert!(
            serde_json::from_value::<OfficePatch>(bad.clone()).is_err(),
            "{bad}"
        );
    }
    // Old payloads read as before.
    let old: OfficePatch = serde_json::from_value(
        json!({ "op": "docx_set_paragraph_style", "block_index": 0, "alignment": "center" }),
    )
    .unwrap();
    assert!(matches!(
        old,
        OfficePatch::DocxSetParagraphStyle {
            line_spacing: None,
            indent_left_pt: None,
            ..
        }
    ));
}

#[test]
fn duplicate_shapes_and_pictures() {
    let before = pptx();
    let out = apply(
        &before,
        json!([
            { "op": "pptx_duplicate_shape", "slide_index": 1, "shape": { "id": 3 } },
            { "op": "pptx_duplicate_shape", "slide_index": 0, "slide_id": 256, "shape": { "id": 4 }, "dx_emu": -1000000, "dy_emu": 0 },
            { "op": "pptx_replace_shape_text", "slide_index": 1, "shape": { "id": 5 }, "expect_text": "Overlapping box", "new_text": "Copy" },
        ]),
    );
    let deck = inspect_pptx(&out.bytes).unwrap();
    let s1 = &deck.slides[1].shapes;
    assert_eq!(s1.len(), 4);
    assert_eq!(
        (s1[3].shape_id, s1[3].name.as_deref(), s1[3].text.as_str()),
        (Some(5), Some("TextBox 2"), "Copy")
    );
    assert_eq!(s1[1].text, "Overlapping box");
    let (a, b) = (s1[1].bounds.unwrap(), s1[3].bounds.unwrap());
    assert_eq!(
        (b.x - a.x, b.y - a.y, b.cx, b.cy),
        (190_500, 190_500, a.cx, a.cy)
    );
    let pics = &deck.slides[0].shapes;
    assert_eq!(pics.len(), 4);
    assert_eq!(
        (pics[3].shape_id, pics[3].bounds.unwrap().x),
        (Some(5), 5_000_000)
    );
    // The copy shares the picture's image: no new parts.
    assert!(out.added_parts.is_empty());
    let slide = entry_text(&out.bytes, "ppt/slides/slide1.xml");
    assert_eq!(
        slide.matches(r#"<a:blip r:embed="rId3"/>"#).count(),
        2,
        "{slide}"
    );

    // Placeholders stay single; positions stay on the grid.
    let err = fail(
        &before,
        json!([{ "op": "pptx_duplicate_shape", "slide_index": 0, "shape": { "id": 2 } }]),
    );
    assert!(reason(err).contains("placeholder"));
    let err = fail(
        &before,
        json!([{ "op": "pptx_duplicate_shape", "slide_index": 1, "shape": { "id": 3 }, "dx_emu": i64::MAX }]),
    );
    assert!(matches!(err, PatchError::InvalidPatch { .. }));
    // Creation ids are not copied.
    let parts = edit(pptx_parts(), "ppt/slides/slide2.xml", |s| {
        s.replacen(r#"name="TextBox 2"/>"#, r#"name="TextBox 2"><a:extLst><a:ext uri="{FF2B5EF4-FFF2-40B4-BE49-F238E27FC236}"><a16:creationId xmlns:a16="http://schemas.microsoft.com/office/drawing/2014/main" id="{11111111-2222-3333-4444-555555555555}"/></a:ext></a:extLst></p:cNvPr>"#, 1)
    });
    let out = apply(
        &zip_of(&parts),
        json!([{ "op": "pptx_duplicate_shape", "slide_index": 1, "shape": { "id": 3 } }]),
    );
    assert_eq!(
        entry_text(&out.bytes, "ppt/slides/slide2.xml")
            .matches("creationId")
            .count(),
        1
    );
}

// -- review fixes (Step 4) ----------------------------------------------------

/// A two-sheet workbook: `first` and `second` (both visible), with `extra`
/// formulas on the second sheet and `names` defined.
fn two_sheets(first: &str, second_cells: &str, names: &str) -> Vec<u8> {
    let first_x = pill_office_test_escape(first);
    let parts = edit(
        xlsx_parts(&XlsxOpts {
            chart: false,
            ..XlsxOpts::default()
        }),
        "xl/workbook.xml",
        |s| {
            s.replace(r#" state="hidden""#, "")
                .replace(r#"name="Sales""#, &format!(r#"name="{first_x}""#))
                .replace(
                    r#"<definedNames><definedName name="Total">Sales!$B$4</definedName></definedNames>"#,
                    names,
                )
        },
    );
    let parts = edit(parts, "xl/worksheets/sheet2.xml", |s| {
        let start = s.find("<sheetData>").unwrap();
        let end = s.find("</worksheet>").unwrap();
        format!(
            "{}<sheetData><row r=\"1\">{second_cells}</row></sheetData>{}",
            &s[..start],
            &s[end..]
        )
    });
    zip_of(&parts)
}

fn pill_office_test_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

#[test]
fn delete_sheet_sees_escaped_names_3d_spans_and_table_names() {
    // P1-1: `P&L` is written `P&amp;L` in the other sheet's formula.
    let book = two_sheets("P&L", r#"<c r="A1"><f>'P&amp;L'!B2*2</f><v>1</v></c>"#, "");
    let err = fail(
        &book,
        json!([{ "op": "xlsx_delete_sheet", "sheet": { "name": "P&L" } }]),
    );
    assert!(reason(err).contains("refers to the sheet"));
    // Non-ASCII names around the escape (the decoder's window may end
    // inside a multibyte character).
    for name in ["Доходы&Расходы", "الدخل&المصروفات", "研究&开发部"]
    {
        let f = format!(
            r#"<c r="A1"><f>'{}'!B2*2</f><v>1</v></c>"#,
            pill_office_test_escape(name)
        );
        let book = two_sheets(name, &f, "");
        let err = fail(
            &book,
            json!([{ "op": "xlsx_delete_sheet", "sheet": { "name": name } }]),
        );
        assert!(reason(err).contains("refers to the sheet"), "{name}");
    }
    // Nothing refers to it: it goes.
    let free = two_sheets("P&L", r#"<c r="A1"><v>1</v></c>"#, "");
    apply(
        &free,
        json!([{ "op": "xlsx_delete_sheet", "sheet": { "name": "P&L" } }]),
    );

    // P2-2: either end of a 3D span, quoted or not.
    for f in [
        "SUM(Jan:Mar!B5)",
        "SUM(Feb:Jan!B5)",
        "SUM('Jan:Mar 24'!B5)",
        "SUM('Q1 24:Jan'!B5)",
    ] {
        let book = two_sheets("Jan", &format!(r#"<c r="A1"><f>{f}</f><v>1</v></c>"#), "");
        let err = fail(
            &book,
            json!([{ "op": "xlsx_delete_sheet", "sheet": { "name": "Jan" } }]),
        );
        assert!(reason(err).contains("refers to the sheet"), "{f}");
    }
    // A column range is not a sheet span.
    let cols = two_sheets("A", r#"<c r="A1"><f>SUM(A:A)</f><v>1</v></c>"#, "");
    apply(
        &cols,
        json!([{ "op": "xlsx_delete_sheet", "sheet": { "name": "A" } }]),
    );

    // P2-1: a defined name that reads the sheet's table.
    let names = r#"<definedNames><definedName name="ProductList">Products[Name]</definedName></definedNames>"#;
    let mut parts = edit(
        zip_parts(&two_sheets("Sales", r#"<c r="A1"><v>1</v></c>"#, names)),
        "xl/worksheets/sheet1.xml",
        |s| {
            s.replace(
                "</worksheet>",
                r#"<tableParts count="1"><tablePart r:id="rId9"/></tableParts></worksheet>"#,
            )
        },
    );
    parts.push(part("xl/worksheets/_rels/sheet1.xml.rels", r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/table" Target="../tables/table1.xml"/></Relationships>"#));
    parts.push(part("xl/tables/table1.xml", r#"<table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" id="1" name="Products" displayName="Products" ref="A1:B4"><tableColumns count="2"><tableColumn id="1" name="Name"/><tableColumn id="2" name="Qty"/></tableColumns></table>"#));
    let err = fail(
        &zip_of(&parts),
        json!([{ "op": "xlsx_delete_sheet", "sheet": { "name": "Sales" } }]),
    );
    assert!(reason(err).contains("ProductList"));

    // Macros: the sheet's module would be orphaned.
    let macro_book = zip_of(&xlsx_parts(&XlsxOpts {
        chart: false,
        main_type: SHEET_MACRO,
        extra: vec![("xl/vbaProject.bin".into(), b"\xd0\xcf\x11\xe0fake".to_vec())],
    }));
    let err = fail(
        &macro_book,
        json!([{ "op": "xlsx_delete_sheet", "sheet": { "name": "Summary" } }]),
    );
    assert!(reason(err).contains("macros"));
}

/// The parts of a package, read back.
fn zip_parts(bytes: &[u8]) -> Parts {
    entry_names(bytes)
        .into_iter()
        .map(|n| {
            let mut a = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
            let mut data = Vec::new();
            std::io::Read::read_to_end(&mut a.by_name(&n).unwrap(), &mut data).unwrap();
            (n, data)
        })
        .collect()
}

#[test]
fn delete_first_sheet_before_a_hidden_one_moves_the_active_tab() {
    // Three sheets: Sales (selected), Summary (hidden), Extra; no activeTab.
    let parts = edit(
        xlsx_parts(&XlsxOpts {
            chart: false,
            ..XlsxOpts::default()
        }),
        "xl/workbook.xml",
        |s| {
            s.replace(r#"<definedNames><definedName name="Total">Sales!$B$4</definedName></definedNames>"#, "")
            .replace("</sheets>", r#"<sheet name="Extra" sheetId="5" r:id="rId6"/></sheets>"#)
        },
    );
    let parts = edit(parts, "xl/_rels/workbook.xml.rels", |s| {
        s.replace("</Relationships>", r#"<Relationship Id="rId6" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/></Relationships>"#)
    });
    let parts = edit(parts, "[Content_Types].xml", |s| {
        s.replace("</Types>", r#"<Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>"#)
    });
    let parts = edit(parts, "xl/worksheets/sheet1.xml", |s| {
        s.replace(
            r#"<sheetView workbookViewId="0"/>"#,
            r#"<sheetView tabSelected="1" workbookViewId="0"/>"#,
        )
    });
    // Summary no longer refers to Sales.
    let mut parts = edit(parts, "xl/worksheets/sheet2.xml", |s| {
        s.replace("Sales!B4*2", "1+1")
            .replace("'Sales'!B2+\"Sales!B2\"", "2")
            .replace(r#" location="Sales!A1""#, "")
    });
    parts.push(part("xl/worksheets/sheet3.xml", r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetData/></worksheet>"#));
    let out = apply(
        &zip_of(&parts),
        json!([{ "op": "xlsx_delete_sheet", "sheet": { "name": "Sales" } }]),
    );
    let w = entry_text(&out.bytes, "xl/workbook.xml");
    assert!(w.contains(r#"<workbookView activeTab="1"/>"#), "{w}");
    assert!(entry_text(&out.bytes, "xl/worksheets/sheet3.xml")
        .contains(r#"<sheetView workbookViewId="0" tabSelected="1"/>"#));
}

#[test]
fn freeze_starts_a_scrolled_view_at_the_top() {
    let parts = edit(
        xlsx_parts(&XlsxOpts {
            chart: false,
            ..XlsxOpts::default()
        }),
        "xl/worksheets/sheet1.xml",
        |s| {
            s.replace(r#"<sheetView workbookViewId="0"/>"#, r#"<sheetView topLeftCell="A50" workbookViewId="0"><pivotSelection pane="bottomRight"/></sheetView>"#)
        },
    );
    let out = apply(
        &zip_of(&parts),
        json!([{ "op": "xlsx_set_freeze_panes", "sheet": { "name": "Sales" }, "rows": 1, "cols": 0 }]),
    );
    let s = entry_text(&out.bytes, "xl/worksheets/sheet1.xml");
    assert!(s.contains(r#"<sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView>"#), "{s}");
}

#[test]
fn sizing_a_hidden_row_or_column_shows_it() {
    let parts = edit(
        xlsx_parts(&XlsxOpts {
            chart: false,
            ..XlsxOpts::default()
        }),
        "xl/worksheets/sheet1.xml",
        |s| {
            s.replace(
                "<sheetData>",
                r#"<cols><col min="2" max="2" width="9" hidden="1"/></cols><sheetData>"#,
            )
            .replace(
                r#"<row r="3" spans="1:3">"#,
                r#"<row r="3" spans="1:3" hidden="1">"#,
            )
        },
    );
    let out = apply(
        &zip_of(&parts),
        json!([
            { "op": "xlsx_set_col_width", "sheet": { "name": "Sales" }, "col": "B", "width": 15 },
            { "op": "xlsx_set_row_height", "sheet": { "name": "Sales" }, "row": 3, "height": 20 },
        ]),
    );
    let s = entry_text(&out.bytes, "xl/worksheets/sheet1.xml");
    assert!(
        s.contains(r#"<col min="2" max="2" width="15" customWidth="1"/>"#),
        "{s}"
    );
    assert!(
        s.contains(r#"<row r="3" spans="1:3" ht="20" customHeight="1">"#),
        "{s}"
    );
}

#[test]
fn a_multibyte_color_never_panics() {
    // P1-2: an 8-byte `rgb` whose first character is multibyte.
    let parts = edit(
        xlsx_parts(&XlsxOpts {
            chart: false,
            ..XlsxOpts::default()
        }),
        "xl/styles.xml",
        |s| {
            s.replace(
            "<cellXfs",
            r#"<fonts count="1"><font><color rgb="€12345"/><sz val="NaN"/></font></fonts><fills count="1"><fill><patternFill patternType="solid"><fgColor rgb="中12345"/></patternFill></fill></fills><borders count="1"><border><left style="thin"><color rgb="€€"/></left></border></borders><cellXfs"#,
        )
        },
    );
    let book = zip_of(&parts);
    let snap = read_range(&book, &sheet("Sales"), "A1:B4", 20).unwrap();
    let look = &snap.styles[&1];
    assert_eq!(
        (
            look.font_color.as_deref(),
            look.fill_color.as_deref(),
            look.font_size
        ),
        (None, None, None)
    );
    assert!(inspect_xlsx(&book).is_ok());
}

#[test]
fn vertical_merges_follow_grid_columns() {
    let tc = |text: &str, pr: &str| {
        format!("<w:tc><w:tcPr>{pr}</w:tcPr><w:p><w:r><w:t>{text}</w:t></w:r></w:p></w:tc>")
    };
    // Row 0: [A (2 columns) | B starts a merge]; row 1: [C | D | E continues it].
    let table = format!(
        "<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w=\"1000\"/><w:gridCol w:w=\"1000\"/><w:gridCol w:w=\"1000\"/></w:tblGrid><w:tr>{}{}</w:tr><w:tr>{}{}{}</w:tr></w:tbl>",
        tc("A", "<w:gridSpan w:val=\"2\"/>"),
        tc("B", "<w:vMerge w:val=\"restart\"/>"),
        tc("C", ""),
        tc("D", ""),
        tc("E", "<w:vMerge/>"),
    );
    let parts = edit(docx_parts(false), "word/document.xml", |s| {
        let start = s.find("<w:tbl>").unwrap();
        let end = s.find("</w:tbl>").unwrap() + "</w:tbl>".len();
        format!("{}{table}{}", &s[..start], &s[end..])
    });
    let before = zip_of(&parts);
    let out = apply(
        &before,
        json!([{ "op": "docx_insert_table_row", "block_index": 4, "at_row": 1 }]),
    );
    let doc = entry_text(&out.bytes, "word/document.xml");
    // The new row's second cell (grid column 2) continues B's merge.
    assert!(
        doc.contains(r#"<w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p/></w:tc><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc></w:tr>"#),
        "{doc}"
    );
    // Deleting the row that starts the merge is refused; the one that
    // continues it may go.
    let err = fail(
        &before,
        json!([{ "op": "docx_delete_table_row", "block_index": 4, "row": 0 }]),
    );
    assert!(reason(err).contains("vertical merge"));
    apply(
        &before,
        json!([{ "op": "docx_delete_table_row", "block_index": 4, "row": 1 }]),
    );
}

#[test]
fn run_fonts_keep_east_asian_and_indents_drop_character_units() {
    let parts = edit(docx_parts(false), "word/document.xml", |s| {
        s.replace(
            r#"<w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Revenue grew </w:t>"#,
            r#"<w:rPr><w:rFonts w:asciiTheme="minorHAnsi" w:eastAsia="MS Mincho" w:hint="eastAsia"/><w:b/></w:rPr><w:t xml:space="preserve">Revenue grew </w:t>"#,
        )
        .replace(r#"<w:pPr><w:jc w:val="both"/></w:pPr>"#, r#"<w:pPr><w:ind w:leftChars="200" w:left="420"/><w:jc w:val="both"/></w:pPr>"#)
    });
    let out = apply(
        &zip_of(&parts),
        json!([
            { "op": "docx_set_run_format", "block_index": 1, "start": 0, "end": 13, "format": { "font_family": "Georgia" } },
            { "op": "docx_set_paragraph_style", "block_index": 1, "indent_left_pt": 36 },
        ]),
    );
    let doc = entry_text(&out.bytes, "word/document.xml");
    assert!(doc.contains(r#"<w:rFonts w:eastAsia="MS Mincho" w:hint="eastAsia" w:ascii="Georgia" w:hAnsi="Georgia" w:cs="Georgia"/>"#), "{doc}");
    assert!(doc.contains(r#"<w:ind w:left="720"/>"#), "{doc}");
}

#[test]
fn duplicate_keeps_other_extensions_and_empty_text_formats_are_allowed() {
    let parts = edit(pptx_parts(), "ppt/slides/slide2.xml", |s| {
        s.replacen(r#"name="TextBox 2"/>"#, r#"name="TextBox 2"><a:extLst><a:ext uri="{FF2B5EF4-FFF2-40B4-BE49-F238E27FC236}"><a16:creationId xmlns:a16="http://schemas.microsoft.com/office/drawing/2014/main" id="{11111111-2222-3333-4444-555555555555}"/></a:ext><a:ext uri="{C183D7F6-B498-43B3-948B-1728B52AA6E4}"><adec:decorative xmlns:adec="http://schemas.microsoft.com/office/drawing/2017/decorative" val="1"/></a:ext></a:extLst></p:cNvPr>"#, 1)
    });
    let out = apply(
        &zip_of(&parts),
        json!([
            { "op": "pptx_duplicate_shape", "slide_index": 1, "shape": { "id": 3 } },
            { "op": "pptx_set_shape_style", "slide_index": 1, "shape": { "id": 2 }, "style": { "font_family": "Georgia", "text": {} } },
        ]),
    );
    let slide = entry_text(&out.bytes, "ppt/slides/slide2.xml");
    assert_eq!(slide.matches("creationId").count(), 1, "{slide}");
    assert_eq!(slide.matches("adec:decorative").count(), 2, "{slide}");
    assert!(slide.contains(r#"<a:latin typeface="Georgia"/>"#));
}

#[test]
fn readback_json_leaves_out_what_is_not_set() {
    assert_eq!(
        serde_json::to_string(&pill_office::RunFormat::default()).unwrap(),
        "{}"
    );
    assert_eq!(
        serde_json::to_string(&pill_office::RunFormat {
            bold: Some(true),
            ..Default::default()
        })
        .unwrap(),
        r#"{"bold":true}"#
    );
    assert_eq!(
        serde_json::to_string(&pill_office::CellFormat::default()).unwrap(),
        "{}"
    );
    assert_eq!(
        serde_json::to_string(&pill_office::ParagraphFormat::default()).unwrap(),
        "{}"
    );
    // And reads back, defaults filled in.
    let f: pill_office::CellFormat = serde_json::from_str("{}").unwrap();
    assert_eq!(f, pill_office::CellFormat::default());
    // A range without styles carries no style table.
    let v = serde_json::to_value(read_range(&plain_xlsx(), &sheet("Sales"), "A1:A2", 4).unwrap())
        .unwrap();
    assert!(v.get("styles").is_none(), "{v}");
    assert!(v["cells"][0].get("format").is_none());
}
