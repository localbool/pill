//! Spreadsheet surgical operations: values, formulas, styles, sheets, and
//! fail-closed row and column shifts.

mod common;

use common::*;
use pill_office::{
    apply_operations, apply_patches, blank_xlsx, inspect_xlsx, read_range, target_hash, CellStyle,
    CellValue, OfficeChange, OfficePatch, OperationBatch, PatchError, RefusalCode, SheetSelector,
    Target,
};
use serde_json::json;

fn sales() -> SheetSelector {
    SheetSelector::Name("Sales".into())
}

fn ops(v: serde_json::Value) -> Vec<OfficePatch> {
    serde_json::from_value(v).unwrap()
}

fn cell(bytes: &[u8], sheet: &str, a: &str) -> pill_office::CellSnapshot {
    read_range(bytes, &SheetSelector::Name(sheet.into()), a, 1)
        .unwrap()
        .cells
        .remove(0)
}

/// Every entry not reported as touched keeps its compressed bytes and CRC.
fn assert_raw_preserved(before: &[u8], after: &[u8], touched: &[String]) {
    for name in entry_names(before) {
        if touched.contains(&name) {
            continue;
        }
        assert_eq!(
            raw_entry(before, &name),
            raw_entry(after, &name),
            "{name} was not copied raw"
        );
    }
}

fn unsupported(err: PatchError) -> String {
    match err {
        PatchError::Unsupported { reason, .. } => reason,
        other => panic!("expected a refusal, got {other:?}"),
    }
}

#[test]
fn set_value_and_formula_with_stale_cache_cleared() {
    let before = plain_xlsx();
    let out = apply_patches(
        &before,
        &ops(json!([
            { "op": "xlsx_set_cell_value", "sheet": { "name": "Sales" }, "cell": "B2", "value": { "type": "number", "value": 7 } },
            { "op": "xlsx_set_cell_formula", "sheet": { "name": "Sales" }, "cell": "D2", "formula": "=B2*3" },
            { "op": "xlsx_set_cell_formula", "sheet": { "name": "Sales" }, "cell": "D3", "formula": "B3*3", "cached_value": { "type": "number", "value": 751.5 } },
            { "op": "xlsx_set_cell_value", "sheet": { "name": "Sales" }, "cell": "A1", "value": { "type": "text", "value": "المنطقة — Région" } },
        ])),
    )
    .unwrap();
    let sheet = entry_text(&out.bytes, "xl/worksheets/sheet1.xml");
    assert!(sheet.contains(r#"<c r="D2"><f>B2*3</f></c>"#), "{sheet}");
    assert!(
        sheet.contains(r#"<c r="D3"><f>B3*3</f><v>751.5</v></c>"#),
        "{sheet}"
    );
    assert!(sheet.contains("المنطقة — Région"));
    assert!(out.recalc_on_load);
    assert!(entry_text(&out.bytes, "xl/workbook.xml").contains("fullCalcOnLoad=\"1\""));
    assert_eq!(
        cell(&out.bytes, "Sales", "A1").value,
        CellValue::Text("المنطقة — Région".into())
    );
    // Shared strings are never renumbered.
    assert_raw_preserved(&before, &out.bytes, &out.modified_parts);
    assert!(!out
        .modified_parts
        .iter()
        .any(|p| p.contains("sharedStrings")));
}

#[test]
fn stale_cell_hash_refuses_the_whole_batch() {
    let before = plain_xlsx();
    let target = Target::Cell {
        sheet: sales(),
        cell: "B2".into(),
    };
    let hash = target_hash(&before, &target).unwrap();
    let good = OperationBatch {
        base_hash: None,
        ops: ops(json!([
            { "op": "xlsx_set_cell_value", "sheet": { "name": "Sales" }, "cell": "B2", "value": { "type": "number", "value": 1 }, "expected_hash": hash },
        ])),
    };
    let edited = apply_operations(&before, &good).unwrap().bytes;
    // The same edit against the edited workbook is stale.
    let err = apply_operations(&edited, &good).unwrap_err();
    assert_eq!(err.code, RefusalCode::StaleHash);
    assert_eq!(err.op_index, Some(0));
    // An earlier good operation in a refused batch leaves no trace.
    let batch = OperationBatch {
        base_hash: None,
        ops: ops(json!([
            { "op": "xlsx_set_cell_value", "sheet": { "name": "Sales" }, "cell": "C9", "value": { "type": "number", "value": 1 } },
            { "op": "expect_hash", "target": { "kind": "cell", "sheet": { "name": "Sales" }, "cell": "B2" }, "hash": hash },
        ])),
    };
    let err = apply_operations(&edited, &batch).unwrap_err();
    assert_eq!((err.code, err.op_index), (RefusalCode::StaleHash, Some(1)));
}

#[test]
fn number_formats_and_styles_are_added_never_changed() {
    let before = plain_xlsx();
    let out = apply_patches(
        &before,
        &ops(json!([
            { "op": "xlsx_set_number_format", "sheet": { "name": "Sales" }, "range": "B2:B3", "format_code": "#,##0.00" },
            { "op": "xlsx_set_number_format", "sheet": { "name": "Sales" }, "range": "B4", "format_code": "0.0%" },
        ])),
    )
    .unwrap();
    let styles = entry_text(&out.bytes, "xl/styles.xml");
    // The original formats are untouched; new ones are appended.
    assert!(
        styles.contains(r#"<xf numFmtId="0"/><xf numFmtId="164" applyNumberFormat="1"/>"#),
        "{styles}"
    );
    assert!(styles.contains(r#"<cellXfs count="4">"#), "{styles}");
    assert!(styles.contains(r#"formatCode="0.0%""#), "{styles}");
    assert_eq!(
        cell(&out.bytes, "Sales", "B2").number_format.as_deref(),
        Some("#,##0.00")
    );
    assert_eq!(
        cell(&out.bytes, "Sales", "B4").number_format.as_deref(),
        Some("0.0%")
    );
    // Untouched cells keep their style index.
    let sheet = entry_text(&out.bytes, "xl/worksheets/sheet1.xml");
    assert!(sheet.contains(r#"<c r="A2" t="s"><v>2</v></c>"#));
    assert_eq!(
        cell(&out.bytes, "Sales", "B2").value,
        CellValue::Number(100.0)
    );
    assert_raw_preserved(&before, &out.bytes, &out.modified_parts);
}

#[test]
fn styles_on_a_blank_workbook_create_cells() {
    let before = blank_xlsx();
    let style = CellStyle {
        bold: Some(true),
        italic: Some(true),
        font_color: Some("#C00000".into()),
        fill_color: Some("FFFF00".into()),
        horizontal: Some(pill_office::HorizontalAlignment::Right),
        wrap_text: Some(true),
        ..CellStyle::default()
    };
    let out = apply_patches(
        &before,
        &[
            OfficePatch::XlsxSetCellStyle {
                sheet: SheetSelector::Index(0),
                range: "A1:B2".into(),
                style: style.clone(),
                expected_hash: None,
            },
            OfficePatch::XlsxSetCellValue {
                sheet: SheetSelector::Index(0),
                cell: "B2".into(),
                value: CellValue::Text("مرحبا".into()),
                expect: None,
                expected_hash: None,
            },
        ],
    )
    .unwrap();
    let styles = entry_text(&out.bytes, "xl/styles.xml");
    assert!(styles.contains(r#"<fonts count="2">"#), "{styles}");
    assert!(styles.contains(r#"<fills count="3">"#), "{styles}");
    assert!(styles.contains(r#"rgb="FFC00000""#), "{styles}");
    assert!(
        styles.contains(r#"<alignment horizontal="right" wrapText="1"/>"#),
        "{styles}"
    );
    let sheet = entry_text(&out.bytes, "xl/worksheets/sheet1.xml");
    assert!(sheet.contains(r#"<c r="A1" s="1"/>"#), "{sheet}");
    assert!(sheet.contains("مرحبا"));
    assert!(sheet.contains(r#"<dimension ref="A1:B2"/>"#), "{sheet}");
    // One derived format for every cell of the range.
    assert!(styles.contains(r#"<cellXfs count="2">"#), "{styles}");
}

#[test]
fn add_sheet_in_the_middle_keeps_positions_consistent() {
    let before = plain_xlsx();
    let out = apply_patches(
        &before,
        &ops(json!([
            { "op": "xlsx_add_sheet", "name": "خطة Q3", "position": 1 },
            { "op": "xlsx_set_cell_value", "sheet": { "name": "خطة Q3" }, "cell": "A1", "value": { "type": "number", "value": 3 } },
        ])),
    )
    .unwrap();
    let wb = inspect_xlsx(&out.bytes).unwrap();
    let names: Vec<&str> = wb.sheets.iter().map(|s| s.name.as_str()).collect();
    assert_eq!(names, ["Sales", "خطة Q3", "Summary"]);
    assert_eq!(wb.sheets[1].sheet_id, 5);
    assert_eq!(
        cell(&out.bytes, "خطة Q3", "A1").value,
        CellValue::Number(3.0)
    );
    assert!(out
        .added_parts
        .contains(&"xl/worksheets/sheet3.xml".to_string()));
    let ct = entry_text(&out.bytes, "[Content_Types].xml");
    assert!(ct.contains("/xl/worksheets/sheet3.xml"));
    let diff = pill_office::diff_packages(&before, &out.bytes).unwrap();
    assert!(diff
        .changes
        .iter()
        .any(|c| matches!(c, OfficeChange::SheetAdded { name, .. } if name == "خطة Q3")));
    assert_raw_preserved(&before, &out.bytes, &out.modified_parts);
    // Duplicate names are refused.
    let err = apply_patches(
        &before,
        &ops(json!([{ "op": "xlsx_add_sheet", "name": "sales" }])),
    )
    .unwrap_err();
    assert!(matches!(err, PatchError::InvalidPatch { .. }), "{err:?}");
}

#[test]
fn insert_rows_moves_cells_formulas_names_and_merges() {
    let before = plain_xlsx();
    let out = apply_patches(
        &before,
        &ops(json!([{ "op": "xlsx_insert_rows", "sheet": { "name": "Sales" }, "row": 2, "count": 1 }])),
    )
    .unwrap();
    let total = cell(&out.bytes, "Sales", "B5");
    assert_eq!(total.formula.as_deref(), Some("SUM(B3:B4)"));
    assert_eq!(total.value, CellValue::Number(350.5));
    assert_eq!(
        cell(&out.bytes, "Sales", "A3").value,
        CellValue::Text("North".into())
    );
    assert_eq!(cell(&out.bytes, "Sales", "A2").value, CellValue::Empty);
    let sheet = entry_text(&out.bytes, "xl/worksheets/sheet1.xml");
    assert!(
        sheet.contains(r#"<f t="shared" ref="C3:C4" si="0">B3*2</f>"#),
        "{sheet}"
    );
    assert!(sheet.contains(r#"<mergeCell ref="A7:B7"/>"#), "{sheet}");
    assert!(sheet.contains(r#"<dimension ref="A1:C6"/>"#), "{sheet}");
    let summary = cell(&out.bytes, "Summary", "A1");
    assert_eq!(summary.formula.as_deref(), Some("Sales!B5*2"));
    let summary2 = cell(&out.bytes, "Summary", "A2");
    // A string that looks like a reference is not one.
    assert_eq!(summary2.formula.as_deref(), Some("'Sales'!B3+\"Sales!B2\""));
    let wbx = entry_text(&out.bytes, "xl/workbook.xml");
    assert!(
        wbx.contains("<definedName name=\"Total\">Sales!$B$5</definedName>"),
        "{wbx}"
    );
    assert!(wbx.contains("fullCalcOnLoad=\"1\""));
    // The calculation chain no longer matches the cells: dropped.
    assert!(out.removed_parts.contains(&"xl/calcChain.xml".to_string()));
    assert!(!entry_text(&out.bytes, "[Content_Types].xml").contains("calcChain"));
    assert!(!entry_text(&out.bytes, "xl/_rels/workbook.xml.rels").contains("calcChain"));
    assert_raw_preserved(
        &before,
        &out.bytes,
        &[out.modified_parts.clone(), out.removed_parts.clone()].concat(),
    );
}

#[test]
fn insert_and_delete_columns() {
    let before = plain_xlsx();
    let out = apply_patches(
        &before,
        &ops(json!([{ "op": "xlsx_insert_cols", "sheet": { "name": "Sales" }, "col": "B", "count": 2 }])),
    )
    .unwrap();
    assert_eq!(
        cell(&out.bytes, "Sales", "D4").formula.as_deref(),
        Some("SUM(D2:D3)")
    );
    assert_eq!(
        cell(&out.bytes, "Summary", "A1").formula.as_deref(),
        Some("Sales!D4*2")
    );
    let sheet = entry_text(&out.bytes, "xl/worksheets/sheet1.xml");
    assert!(sheet.contains(r#"<mergeCell ref="A6:D6"/>"#), "{sheet}");
    assert!(!sheet.contains("spans="), "{sheet}");
    // And back: deleting the two empty columns restores every value.
    let back = apply_patches(
        &out.bytes,
        &ops(json!([{ "op": "xlsx_delete_cols", "sheet": { "name": "Sales" }, "col": "B", "count": 2 }])),
    )
    .unwrap();
    assert_eq!(
        cell(&back.bytes, "Sales", "B4").formula.as_deref(),
        Some("SUM(B2:B3)")
    );
    assert_eq!(
        cell(&back.bytes, "Summary", "A1").formula.as_deref(),
        Some("Sales!B4*2")
    );
    assert_eq!(
        cell(&back.bytes, "Sales", "B2").value,
        CellValue::Number(100.0)
    );
}

#[test]
fn delete_rows_shrinks_ranges_and_refuses_lost_references() {
    let before = plain_xlsx();
    let out = apply_patches(
        &before,
        &ops(json!([{ "op": "xlsx_delete_rows", "sheet": { "name": "Sales" }, "row": 5, "count": 1 }])),
    )
    .unwrap();
    let sheet = entry_text(&out.bytes, "xl/worksheets/sheet1.xml");
    assert!(!sheet.contains("#DIV/0!"), "{sheet}");
    assert!(sheet.contains(r#"<mergeCell ref="A5:B5"/>"#), "{sheet}");
    // A formula elsewhere refers to B4: deleting row 4 is refused.
    let err = apply_patches(
        &before,
        &ops(json!([{ "op": "xlsx_delete_rows", "sheet": { "name": "Sales" }, "row": 4, "count": 1 }])),
    )
    .unwrap_err();
    assert!(unsupported(err).contains("would be deleted"));
    // Column A anchors the merge A6:B6: refused.
    let err = apply_patches(
        &before,
        &ops(json!([{ "op": "xlsx_delete_cols", "sheet": { "name": "Sales" }, "col": "A", "count": 1 }])),
    )
    .unwrap_err();
    assert!(unsupported(err).contains("merged cells A6:B6"));
    // Without the merge, a hyperlink elsewhere still points at A1.
    let parts = edit(
        xlsx_parts(&XlsxOpts {
            chart: false,
            ..XlsxOpts::default()
        }),
        "xl/worksheets/sheet1.xml",
        |s| {
            s.replace(
                r#"<mergeCells count="1"><mergeCell ref="A6:B6"/></mergeCells>"#,
                "",
            )
        },
    );
    let err = apply_patches(
        &zip_of(&parts),
        &ops(json!([{ "op": "xlsx_delete_cols", "sheet": { "name": "Sales" }, "col": "A", "count": 1 }])),
    )
    .unwrap_err();
    assert!(unsupported(err).contains("deleted"));
}

#[test]
fn shifts_fail_closed_on_charts_shared_formulas_and_validations() {
    // A chart is anchored over rows 2-16 and refers to B2:B3.
    let with_chart = xlsx();
    let err = apply_patches(
        &with_chart,
        &ops(json!([{ "op": "xlsx_insert_rows", "sheet": { "name": "Sales" }, "row": 2, "count": 1 }])),
    )
    .unwrap_err();
    assert!(unsupported(err).contains("anchored"));
    // Below the chart and its data, the shift is safe.
    let out = apply_patches(
        &with_chart,
        &ops(json!([{ "op": "xlsx_insert_rows", "sheet": { "name": "Sales" }, "row": 20, "count": 3 }])),
    )
    .unwrap();
    assert_eq!(
        entry_text(&with_chart, "xl/charts/chart1.xml"),
        entry_text(&out.bytes, "xl/charts/chart1.xml")
    );
    // Splitting the shared formula over C2:C3.
    let err = apply_patches(
        &plain_xlsx(),
        &ops(json!([{ "op": "xlsx_insert_rows", "sheet": { "name": "Sales" }, "row": 3, "count": 1 }])),
    )
    .unwrap_err();
    assert!(unsupported(err).contains("shared formula"));
    // Conditional formatting over the moved cells.
    let parts = edit(
        xlsx_parts(&XlsxOpts {
            chart: false,
            ..XlsxOpts::default()
        }),
        "xl/worksheets/sheet1.xml",
        |s| {
            s.replace(
            "<mergeCells",
            r#"<conditionalFormatting sqref="B2:B10"><cfRule type="cellIs" priority="1" operator="greaterThan"><formula>100</formula></cfRule></conditionalFormatting><mergeCells"#,
        )
        },
    );
    let err = apply_patches(
        &zip_of(&parts),
        &ops(json!([{ "op": "xlsx_insert_rows", "sheet": { "name": "Sales" }, "row": 6, "count": 1 }])),
    )
    .unwrap_err();
    assert!(unsupported(err).contains("conditional formatting"));
    // A pivot table on the sheet.
    let parts = xlsx_parts(&XlsxOpts {
        chart: false,
        extra: vec![
            part(
                "xl/worksheets/_rels/sheet1.xml.rels",
                r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotTable" Target="../pivotTables/pivotTable1.xml"/></Relationships>"#,
            ),
            part(
                "xl/pivotTables/pivotTable1.xml",
                r#"<pivotTableDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" name="P"/>"#,
            ),
        ],
        ..XlsxOpts::default()
    });
    let err = apply_patches(
        &zip_of(&parts),
        &ops(json!([{ "op": "xlsx_insert_rows", "sheet": { "name": "Sales" }, "row": 30, "count": 1 }])),
    )
    .unwrap_err();
    assert!(unsupported(err).contains("pivot table"));
}

#[test]
fn shifted_cells_and_edits_combine_in_one_batch() {
    let before = plain_xlsx();
    let out = apply_patches(
        &before,
        &ops(json!([
            { "op": "xlsx_set_cell_value", "sheet": { "name": "Sales" }, "cell": "B3", "value": { "type": "number", "value": 300 } },
            { "op": "xlsx_insert_rows", "sheet": { "name": "Sales" }, "row": 1, "count": 1 },
            { "op": "xlsx_set_cell_value", "sheet": { "name": "Sales" }, "cell": "A1", "value": { "type": "text", "value": "Header" } },
        ])),
    )
    .unwrap();
    assert_eq!(
        cell(&out.bytes, "Sales", "B4").value,
        CellValue::Number(300.0)
    );
    assert_eq!(
        cell(&out.bytes, "Sales", "A1").value,
        CellValue::Text("Header".into())
    );
    assert_eq!(
        cell(&out.bytes, "Sales", "A2").value,
        CellValue::Text("Region".into())
    );
    assert!(out.preservation.ok);
}

// -- xlsx_set_formula_caches ------------------------------------------------

fn caches(entries: serde_json::Value) -> Vec<OfficePatch> {
    ops(json!([{ "op": "xlsx_set_formula_caches", "entries": entries }]))
}

/// An entry's stored bytes and CRC: equal means byte-identical content.
fn sha(bytes: &[u8], name: &str) -> (Vec<u8>, u32) {
    raw_entry(bytes, name)
}

#[test]
fn formula_caches_splice_only_t_and_v() {
    let before = plain_xlsx();
    let out = apply_patches(
        &before,
        &caches(json!([
            { "sheet": { "name": "Sales" }, "cell": "B4", "value": { "type": "number", "value": 400.25 } },
            { "sheet": { "name": "Sales" }, "cell": "C3", "value": { "type": "text", "value": "المجموع <&>" } },
            { "sheet": { "name": "Sales" }, "cell": "A5", "value": { "type": "number", "value": 5 } },
            { "sheet": { "name": "Sales" }, "cell": "C2", "value": { "type": "bool", "value": true } },
        ])),
    )
    .unwrap();
    let was = entry_text(&before, "xl/worksheets/sheet1.xml");
    let sheet = entry_text(&out.bytes, "xl/worksheets/sheet1.xml");
    let expected = was
        .replace(
            r#"<c r="B4" s="1"><f>SUM(B2:B3)</f><v>350.5</v></c>"#,
            r#"<c r="B4" s="1"><f>SUM(B2:B3)</f><v>400.25</v></c>"#,
        )
        .replace(
            r#"<c r="C3"><f t="shared" si="0"/><v>501</v></c>"#,
            r#"<c r="C3" t="str"><f t="shared" si="0"/><v>المجموع &lt;&amp;&gt;</v></c>"#,
        )
        .replace(
            r#"<c r="A5" t="e"><f>1/0</f><v>#DIV/0!</v></c>"#,
            r#"<c r="A5"><f>1/0</f><v>5</v></c>"#,
        )
        .replace(
            r#"<c r="C2"><f t="shared" ref="C2:C3" si="0">B2*2</f><v>200</v></c>"#,
            r#"<c r="C2" t="b"><f t="shared" ref="C2:C3" si="0">B2*2</f><v>1</v></c>"#,
        );
    assert_ne!(was, expected, "the fixture changed");
    // Byte-for-byte: only the four cells' `t` and `<v>` moved.
    assert_eq!(sheet, expected);
    assert_eq!(out.modified_parts, vec!["xl/worksheets/sheet1.xml"]);
    assert!(out.added_parts.is_empty() && out.removed_parts.is_empty());
    // A cached result never asks for a recalculation, never touches the
    // shared strings, the calc chain or the workbook.
    assert!(!out.recalc_on_load);
    assert_raw_preserved(&before, &out.bytes, &out.modified_parts);
    assert_eq!(
        cell(&out.bytes, "Sales", "B4").value,
        CellValue::Number(400.25)
    );
    assert_eq!(
        cell(&out.bytes, "Sales", "B4").formula.as_deref(),
        Some("SUM(B2:B3)")
    );
    assert_eq!(
        cell(&out.bytes, "Sales", "C3").value,
        CellValue::Text("المجموع <&>".into())
    );
    assert_eq!(cell(&out.bytes, "Sales", "C2").value, CellValue::Bool(true));
}

#[test]
fn formula_caches_that_already_match_rewrite_nothing() {
    let before = plain_xlsx();
    let same = caches(json!([
        { "sheet": { "name": "Sales" }, "cell": "B4", "value": { "type": "number", "value": 350.5 } },
        // Decimal round-trip noise is the same number.
        { "sheet": { "name": "Sales" }, "cell": "C2", "value": { "type": "number", "value": 200.00000000000003 } },
        { "sheet": { "name": "Sales" }, "cell": "A5", "value": { "type": "error", "value": "#DIV/0!" } },
        { "sheet": { "name": "Summary" }, "cell": "A1", "value": { "type": "number", "value": 701 } },
    ]));
    let out = apply_patches(&before, &same).unwrap();
    assert!(out.modified_parts.is_empty(), "{:?}", out.modified_parts);
    for name in entry_names(&before) {
        assert_eq!(sha(&before, &name), sha(&out.bytes, &name), "{name}");
    }
    // An untouched sheet stays SHA-256 identical when another one changes.
    let out = apply_patches(
        &before,
        &caches(json!([
            { "sheet": { "name": "Sales" }, "cell": "B4", "value": { "type": "number", "value": 1 } },
            { "sheet": { "name": "Summary" }, "cell": "A1", "value": { "type": "number", "value": 701 } },
        ])),
    )
    .unwrap();
    assert_eq!(out.modified_parts, vec!["xl/worksheets/sheet1.xml"]);
    assert_eq!(
        sha(&before, "xl/worksheets/sheet2.xml"),
        sha(&out.bytes, "xl/worksheets/sheet2.xml")
    );
    // No entries: a clean no-op.
    let out = apply_patches(&before, &caches(json!([]))).unwrap();
    assert!(out.modified_parts.is_empty());
}

#[test]
fn formula_caches_insert_drop_and_never_use_shared_strings() {
    let parts = edit(
        xlsx_parts(&XlsxOpts {
            chart: false,
            ..XlsxOpts::default()
        }),
        "xl/worksheets/sheet1.xml",
        |s| {
            s.replace(
                r#"<c r="B4" s="1"><f>SUM(B2:B3)</f><v>350.5</v></c>"#,
                r#"<c r="B4" s="1"><f>SUM(B2:B3)</f></c>"#,
            )
            .replace(
                r#"<c r="B5" t="b"><v>1</v></c>"#,
                r#"<c r="B5" t="s"><f>A1</f><v>0</v></c>"#,
            )
            .replace(
                r#"<sheetView workbookViewId="0"/>"#,
                r#"<sheetView rightToLeft="1" workbookViewId="0"/>"#,
            )
        },
    );
    let before = zip_of(&parts);
    let out = apply_patches(
        &before,
        &caches(json!([
            { "sheet": { "name": "Sales" }, "cell": "B4", "value": { "type": "number", "value": 350.5 } },
            { "sheet": { "name": "Sales" }, "cell": "B5", "value": { "type": "text", "value": "Region" } },
            { "sheet": { "name": "Sales" }, "cell": "A5", "value": { "type": "empty" } },
        ])),
    )
    .unwrap();
    let sheet = entry_text(&out.bytes, "xl/worksheets/sheet1.xml");
    assert!(
        sheet.contains(r#"<c r="B4" s="1"><f>SUM(B2:B3)</f><v>350.5</v></c>"#),
        "{sheet}"
    );
    assert!(
        sheet.contains(r#"<c r="B5" t="str"><f>A1</f><v>Region</v></c>"#),
        "{sheet}"
    );
    assert!(sheet.contains(r#"<c r="A5"><f>1/0</f></c>"#), "{sheet}");
    assert!(sheet.contains(r#"<sheetView rightToLeft="1" workbookViewId="0"/>"#));
    assert!(!sheet.contains(r#"r="B5" t="s""#));
    assert!(!out
        .modified_parts
        .iter()
        .any(|p| p.contains("sharedStrings")));
}

#[test]
fn formula_caches_keep_full_calc_on_load() {
    let parts = edit(xlsx_parts(&XlsxOpts::default()), "xl/workbook.xml", |s| {
        s.replace(
            r#"<calcPr calcId="191029"/>"#,
            r#"<calcPr calcId="191029" fullCalcOnLoad="1"/>"#,
        )
    });
    let before = zip_of(&parts);
    let out = apply_patches(
        &before,
        &caches(json!([
            { "sheet": { "id": 1 }, "cell": "B4", "value": { "type": "number", "value": 9 } },
        ])),
    )
    .unwrap();
    assert_eq!(out.modified_parts, vec!["xl/worksheets/sheet1.xml"]);
    let wb = entry_text(&out.bytes, "xl/workbook.xml");
    assert!(wb.contains(r#"fullCalcOnLoad="1""#));
    // Charts, drawings and merges ride along untouched.
    assert_raw_preserved(&before, &out.bytes, &out.modified_parts);
    let sheet = entry_text(&out.bytes, "xl/worksheets/sheet1.xml");
    assert!(sheet.contains(
        r#"<mergeCells count="1"><mergeCell ref="A6:B6"/></mergeCells><drawing r:id="rId1"/>"#
    ));
    let batch = OperationBatch {
        base_hash: None,
        ops: caches(json!([
            { "sheet": { "name": "Sales" }, "cell": "B4", "value": { "type": "number", "value": 9 } },
        ])),
    };
    let outcome = apply_operations(&before, &batch).unwrap();
    assert!(!outcome.recalc_on_load);
    assert!(pill_office::inspect_capabilities(&before)
        .unwrap()
        .operations
        .iter()
        .any(|o| o == "xlsx_set_formula_caches"));
}

#[test]
fn formula_caches_fail_closed() {
    let before = plain_xlsx();
    let refuse = |entries: serde_json::Value| apply_patches(&before, &caches(entries)).unwrap_err();
    // A literal value cell, an empty cell and a missing sheet.
    for (cell, sheet) in [("B2", "Sales"), ("Z99", "Sales"), ("A1", "Nope")] {
        let err = refuse(json!([
            { "sheet": { "name": "Sales" }, "cell": "B4", "value": { "type": "number", "value": 1 } },
            { "sheet": { "name": sheet }, "cell": cell, "value": { "type": "number", "value": 1 } },
        ]));
        assert!(
            matches!(err, PatchError::PreconditionFailed { patch_index: 0, .. }),
            "{cell}: {err:?}"
        );
    }
    let invalid = |err: PatchError| matches!(err, PatchError::InvalidPatch { .. });
    assert!(invalid(refuse(json!([
        { "sheet": { "name": "Sales" }, "cell": "B4", "value": { "type": "error", "value": "#OOPS!" } },
    ]))));
    assert!(invalid(refuse(json!([
        { "sheet": { "name": "Sales" }, "cell": "4B", "value": { "type": "number", "value": 1 } },
    ]))));
    assert!(invalid(refuse(json!([
        { "sheet": { "name": "Sales" }, "cell": "B4", "value": { "type": "number", "value": 1 } },
        { "sheet": { "id": 1 }, "cell": "B4", "value": { "type": "number", "value": 2 } },
    ]))));
    assert!(invalid(refuse(json!([
        { "sheet": { "name": "Sales" }, "cell": "B4", "value": { "type": "text", "value": "x".repeat(32_768) } },
    ]))));
    let nan = vec![OfficePatch::XlsxSetFormulaCaches {
        entries: vec![pill_office::FormulaCacheEntry {
            sheet: sales(),
            cell: "B4".into(),
            value: CellValue::Number(f64::NAN),
        }],
    }];
    assert!(invalid(apply_patches(&before, &nan).unwrap_err()));
    let many = vec![OfficePatch::XlsxSetFormulaCaches {
        entries: vec![
            pill_office::FormulaCacheEntry {
                sheet: sales(),
                cell: "B4".into(),
                value: CellValue::Number(1.0),
            };
            pill_office::MAX_CACHE_ENTRIES + 1
        ],
    }];
    assert!(invalid(apply_patches(&before, &many).unwrap_err()));
    // Unknown fields never pass.
    assert!(serde_json::from_value::<Vec<OfficePatch>>(json!([
        { "op": "xlsx_set_formula_caches", "entries": [], "force": true },
    ]))
    .is_err());
    assert!(serde_json::from_value::<Vec<OfficePatch>>(json!([
        { "op": "xlsx_set_formula_caches", "entries": [
            { "sheet": { "name": "Sales" }, "cell": "B4", "value": { "type": "empty" }, "t": "s" },
        ] },
    ]))
    .is_err());
    // Nothing was written by any refusal: the input is untouched.
    assert_eq!(before, plain_xlsx());
}

#[test]
fn rule_features_keep_the_sheet_cells_editable() {
    let parts = edit(
        xlsx_parts(&XlsxOpts {
            chart: false,
            ..XlsxOpts::default()
        }),
        "xl/worksheets/sheet1.xml",
        |s| {
            s.replace(
                "<mergeCells count=\"1\">",
                "<conditionalFormatting sqref=\"B2:B3\"><cfRule type=\"cellIs\" dxfId=\"0\" priority=\"1\" operator=\"greaterThan\"><formula>200</formula></cfRule></conditionalFormatting><dataValidations count=\"1\"><dataValidation type=\"list\" sqref=\"A2:A3\"><formula1>\"North,South\"</formula1></dataValidation></dataValidations><mergeCells count=\"1\">",
            )
        },
    );
    let caps = pill_office::inspect_capabilities(&zip_of(&parts)).unwrap();
    for name in ["data_validation", "conditional_formatting"] {
        let f = caps
            .features
            .iter()
            .find(|f| f.feature == name)
            .unwrap_or_else(|| panic!("no {name} feature"));
        assert_eq!(f.level, pill_office::CapabilityLevel::PreviewOnly, "{name}");
        assert!(f.targets.is_empty(), "{name} names {:?}", f.targets);
        assert_eq!(f.parts, vec!["xl/worksheets/sheet1.xml".to_string()]);
    }
    let cells = caps.features.iter().find(|f| f.feature == "cells").unwrap();
    assert_eq!(cells.level, pill_office::CapabilityLevel::Editable);
    assert!(cells.targets.contains(&"sheet:Sales".to_string()));
    assert!(!caps
        .features
        .iter()
        .filter(|f| f.level != pill_office::CapabilityLevel::Editable)
        .any(|f| f.targets.iter().any(|t| t == "sheet:Sales")));
}

#[test]
fn formula_caches_refuse_cells_whose_value_lives_elsewhere_naming_the_sheet() {
    let cases = [
        (
            r#"<c r="B4" s="1"><f>SUM(B2:B3)</f><v>350.5</v></c>"#,
            r#"<c r="B4" s="1"><f t="dataTable" ref="B4:B4" dt2D="0" dtr="0" r1="B2"/><v>350.5</v></c>"#,
            "'Sales'!B4 anchors a data table",
        ),
        (
            r#"<c r="B4" s="1"><f>SUM(B2:B3)</f><v>350.5</v></c>"#,
            r#"<c r="B4" s="1" vm="1"><f>SUM(B2:B3)</f><v>350.5</v></c>"#,
            "'Sales'!B4 holds a rich value",
        ),
        (
            r#"<c r="B4" s="1"><f>SUM(B2:B3)</f><v>350.5</v></c>"#,
            r#"<c r="B4" s="1" t="inlineStr"><f>SUM(B2:B3)</f><is><t>x</t></is></c>"#,
            "'Sales'!B4 holds an inline string",
        ),
    ];
    for (from, to, reason) in cases {
        let parts = edit(
            xlsx_parts(&XlsxOpts {
                chart: false,
                ..XlsxOpts::default()
            }),
            "xl/worksheets/sheet1.xml",
            |s| s.replace(from, to),
        );
        let err = apply_patches(
            &zip_of(&parts),
            &caches(json!([
                { "sheet": { "name": "Sales" }, "cell": "B4", "value": { "type": "number", "value": 1 } },
            ])),
        )
        .unwrap_err();
        assert!(err.to_string().contains(reason), "{err}");
    }
    let err = apply_patches(
        &plain_xlsx(),
        &caches(json!([
            { "sheet": { "name": "Summary" }, "cell": "A3", "value": { "type": "number", "value": 1 } },
        ])),
    )
    .unwrap_err();
    assert!(
        err.to_string()
            .contains("'Summary'!A3 is not a formula cell"),
        "{err}"
    );
}

#[test]
fn formula_caches_keep_a_prefixed_namespace() {
    // A worksheet written with a prefix (`x:c`, `x:f`, `x:v`), as some
    // generators do: the new `<v>` takes the cell's own prefix.
    let parts = edit(
        xlsx_parts(&XlsxOpts {
            chart: false,
            ..XlsxOpts::default()
        }),
        "xl/worksheets/sheet1.xml",
        |s| {
            let mut out = String::new();
            let mut rest = s;
            while let Some(at) = rest.find('<') {
                out.push_str(&rest[..at]);
                rest = &rest[at..];
                let tag_start = if rest.starts_with("</") { 2 } else { 1 };
                let name: String = rest[tag_start..]
                    .chars()
                    .take_while(|c| c.is_ascii_alphanumeric())
                    .collect();
                let after = rest[tag_start + name.len()..].chars().next();
                if !name.is_empty() && matches!(after, Some(' ' | '>' | '/')) {
                    out.push_str(&rest[..tag_start]);
                    out.push_str("x:");
                    rest = &rest[tag_start..];
                } else {
                    out.push_str(&rest[..tag_start]);
                    rest = &rest[tag_start..];
                }
            }
            out.push_str(rest);
            out.replace(
                "xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"",
                "xmlns:x=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"",
            )
        },
    );
    let before = zip_of(&parts);
    let was = entry_text(&before, "xl/worksheets/sheet1.xml");
    assert!(
        was.contains(r#"<x:c r="B4" s="1"><x:f>SUM(B2:B3)</x:f><x:v>350.5</x:v></x:c>"#),
        "{was}"
    );
    let out = apply_patches(
        &before,
        &caches(json!([
            { "sheet": { "name": "Sales" }, "cell": "B4", "value": { "type": "number", "value": 9 } },
            { "sheet": { "name": "Sales" }, "cell": "C3", "value": { "type": "text", "value": "ok" } },
        ])),
    )
    .unwrap();
    let sheet = entry_text(&out.bytes, "xl/worksheets/sheet1.xml");
    assert!(
        sheet.contains(r#"<x:c r="B4" s="1"><x:f>SUM(B2:B3)</x:f><x:v>9</x:v></x:c>"#),
        "{sheet}"
    );
    assert!(
        sheet.contains(r#"<x:c r="C3" t="str"><x:f t="shared" si="0"/><x:v>ok</x:v></x:c>"#),
        "{sheet}"
    );
    assert_raw_preserved(&before, &out.bytes, &out.modified_parts);
}
