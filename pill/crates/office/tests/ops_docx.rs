//! Document surgical operations: text ranges, run formats, paragraph styles,
//! inserting and deleting paragraphs, table cells.

mod common;

use common::*;
use pill_office::{
    apply_operations, apply_patches, blank_docx, inspect_docx, target_hash, OfficePatch,
    OperationBatch, PatchError, RefusalCode, Target,
};
use serde_json::json;

fn ops(v: serde_json::Value) -> Vec<OfficePatch> {
    serde_json::from_value(v).unwrap()
}

fn texts(bytes: &[u8]) -> Vec<String> {
    inspect_docx(bytes)
        .unwrap()
        .blocks
        .into_iter()
        .map(|b| b.text)
        .collect()
}

fn assert_only_document_changed(before: &[u8], after: &[u8]) {
    for name in entry_names(before) {
        if name == "word/document.xml" {
            continue;
        }
        assert_eq!(
            raw_entry(before, &name),
            raw_entry(after, &name),
            "{name} was not copied raw"
        );
    }
}

fn refused(err: PatchError) -> String {
    match err {
        PatchError::Unsupported { reason, .. } | PatchError::PreconditionFailed { reason, .. } => {
            reason
        }
        other => panic!("expected a refusal, got {other:?}"),
    }
}

#[test]
fn text_range_keeps_every_other_run() {
    let before = docx(false);
    // "Revenue grew 12%." = bold "Revenue grew " + plain "12%.".
    let out = apply_patches(
        &before,
        &ops(json!([{ "op": "docx_replace_text_range", "block_index": 1, "start": 8, "end": 12, "expect_text": "grew", "new_text": "نمت" }])),
    )
    .unwrap();
    assert_eq!(texts(&out.bytes)[1], "Revenue نمت 12%.");
    let doc = entry_text(&out.bytes, "word/document.xml");
    assert!(
        doc.contains(
            r#"<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Revenue نمت </w:t></w:r>"#
        ),
        "{doc}"
    );
    assert!(doc.contains(r#"<w:proofErr w:type="spellStart"/><w:r><w:t>12%.</w:t></w:r><w:bookmarkEnd w:id="0"/>"#), "{doc}");
    assert_only_document_changed(&before, &out.bytes);

    // Across runs: the new text takes the first run's formatting, the tail
    // keeps its own, the marker between them survives.
    let out = apply_patches(
        &before,
        &ops(json!([{ "op": "docx_replace_text_range", "block_index": 1, "start": 8, "end": 15, "expect_text": "grew 12", "new_text": "rose 15" }])),
    )
    .unwrap();
    assert_eq!(texts(&out.bytes)[1], "Revenue rose 15%.");
    let doc = entry_text(&out.bytes, "word/document.xml");
    assert!(doc.contains(r#"<w:t>Revenue rose 15</w:t></w:r><w:proofErr w:type="spellStart"/><w:r><w:t>%.</w:t></w:r>"#), "{doc}");

    // Insertion at a run boundary and a wrong expectation.
    let out = apply_patches(
        &before,
        &ops(json!([{ "op": "docx_replace_text_range", "block_index": 3, "start": 16, "end": 16, "expect_text": "", "new_text": " Very." }])),
    )
    .unwrap();
    assert_eq!(texts(&out.bytes)[3], "Supply is tight. Very.");
    let err = apply_patches(
        &before,
        &ops(json!([{ "op": "docx_replace_text_range", "block_index": 1, "start": 0, "end": 3, "expect_text": "Xyz", "new_text": "a" }])),
    )
    .unwrap_err();
    assert!(refused(err).contains("expected \"Xyz\""));
}

#[test]
fn run_format_splits_runs_at_the_edges() {
    let before = docx(false);
    let out = apply_patches(
        &before,
        &ops(json!([{ "op": "docx_set_run_format", "block_index": 3, "start": 10, "end": 15, "expect_text": "tight", "format": { "italic": true, "color": "c00000", "size_pt": 14 } }])),
    )
    .unwrap();
    let doc = entry_text(&out.bytes, "word/document.xml");
    assert!(doc.contains(r#"<w:r><w:t xml:space="preserve">Supply is </w:t></w:r><w:r><w:rPr><w:i/><w:iCs/><w:color w:val="C00000"/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr><w:t>tight</w:t></w:r><w:r><w:t>.</w:t></w:r><w:commentRangeEnd w:id="1"/>"#), "{doc}");
    assert_eq!(texts(&out.bytes), texts(&before));

    // A whole run: only its properties change, in schema order.
    let out = apply_patches(
        &before,
        &ops(json!([{ "op": "docx_set_run_format", "block_index": 1, "start": 0, "end": 13, "format": { "underline": true, "bold": false } }])),
    )
    .unwrap();
    let doc = entry_text(&out.bytes, "word/document.xml");
    assert!(doc.contains(r#"<w:rPr><w:b w:val="0"/><w:bCs w:val="0"/><w:u w:val="single"/></w:rPr><w:t xml:space="preserve">Revenue grew </w:t>"#), "{doc}");
}

#[test]
fn paragraph_styles_lists_and_direction() {
    let before = blank_docx();
    let out = apply_patches(
        &before,
        &ops(json!([
            { "op": "docx_replace_text_range", "block_index": 0, "start": 0, "end": 0, "expect_text": "", "new_text": "Agenda" },
            { "op": "docx_set_paragraph_style", "block_index": 0, "style_id": "Heading1", "alignment": "center" },
            { "op": "docx_insert_paragraph_after", "block_index": 0, "text": "البند الأول", "style_id": "ListParagraph" },
            { "op": "docx_set_paragraph_style", "block_index": 1, "numbering": { "num_id": 2, "level": 0 } },
        ])),
    )
    .unwrap();
    let doc = entry_text(&out.bytes, "word/document.xml");
    assert!(
        doc.contains(r#"<w:pPr><w:pStyle w:val="Heading1"/><w:jc w:val="center"/></w:pPr>"#),
        "{doc}"
    );
    assert!(doc.contains(r#"<w:pPr><w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr><w:bidi/></w:pPr><w:r><w:rPr><w:rtl/></w:rPr><w:t>البند الأول</w:t></w:r>"#), "{doc}");
    let summary = inspect_docx(&out.bytes).unwrap();
    assert_eq!(summary.outline[0].text, "Agenda");
    assert_eq!(summary.blocks[1].text, "البند الأول");
    // Styles and lists the document lacks are refused.
    for bad in [
        json!({ "op": "docx_set_paragraph_style", "block_index": 0, "style_id": "NoSuchStyle" }),
        json!({ "op": "docx_set_paragraph_style", "block_index": 0, "numbering": { "num_id": 9 } }),
    ] {
        let err = apply_patches(&before, &ops(json!([bad]))).unwrap_err();
        assert!(
            matches!(err, PatchError::PreconditionFailed { .. }),
            "{err:?}"
        );
    }
}

#[test]
fn insert_and_delete_paragraphs_with_exact_collateral_checks() {
    let before = docx(false);
    let out = apply_patches(
        &before,
        &ops(json!([
            { "op": "docx_insert_paragraph_after", "text": "Executive summary" },
            { "op": "docx_delete_paragraph", "block_index": 3, "expect_text": "Risks" },
            // Block 2 is the original block 1 now.
            { "op": "docx_replace_text_range", "block_index": 2, "start": 0, "end": 7, "expect_text": "Revenue", "new_text": "Income" },
            { "op": "docx_insert_paragraph_after", "block_index": 4, "text": "After the table" },
        ])),
    )
    .unwrap();
    assert!(out.preservation.ok, "{:?}", out.preservation.issues);
    assert_eq!(
        texts(&out.bytes),
        [
            "Executive summary",
            "Quarterly Plan",
            "Income grew 12%.",
            "Supply is tight.",
            "Q1\t10\nQ2\t12",
            "After the table",
            "Closing line"
        ]
    );
    assert_only_document_changed(&before, &out.bytes);
    let diff = pill_office::diff_packages(&before, &out.bytes).unwrap();
    assert!(!diff.changes.is_empty());
}

#[test]
fn deleting_refuses_comments_sections_and_split_bookmarks() {
    let before = docx(false);
    let err = apply_patches(&before, &ops(json!([{ "op": "docx_delete_paragraph", "block_index": 3, "expect_text": "Supply is tight." }]))).unwrap_err();
    assert!(refused(err).contains("comment"));
    // The bookmark in block 1 opens and closes there: deleting it is fine.
    let out = apply_patches(&before, &ops(json!([{ "op": "docx_delete_paragraph", "block_index": 1, "expect_text": "Revenue grew 12%." }]))).unwrap();
    assert_eq!(texts(&out.bytes).len(), texts(&before).len() - 1);
    // A bookmark that spans two paragraphs.
    let parts = edit(docx_parts(false), "word/document.xml", |s| {
        s.replace(r#"<w:bookmarkEnd w:id="0"/></w:p>"#, "</w:p>")
            .replace(
                r#"<w:r><w:t>Risks</w:t></w:r>"#,
                r#"<w:r><w:t>Risks</w:t></w:r><w:bookmarkEnd w:id="0"/>"#,
            )
    });
    let err = apply_patches(&zip_of(&parts), &ops(json!([{ "op": "docx_delete_paragraph", "block_index": 1, "expect_text": "Revenue grew 12%." }]))).unwrap_err();
    assert!(refused(err).contains("bookmark"));
    // Neither text nor hash: refused as too blind.
    let err = apply_patches(
        &before,
        &ops(json!([{ "op": "docx_delete_paragraph", "block_index": 2 }])),
    )
    .unwrap_err();
    assert!(matches!(err, PatchError::InvalidPatch { .. }));
    // Text inside a tracked insertion.
    let err = apply_patches(&docx(true), &ops(json!([{ "op": "docx_replace_text_range", "block_index": 5, "start": 4, "end": 14, "expect_text": "text added", "new_text": "New" }]))).unwrap_err();
    assert!(
        refused(err).contains("w:ins"),
        "tracked insertion must refuse"
    );
}

#[test]
fn table_cells_by_hash() {
    let before = docx(false);
    let target = Target::TableCell {
        block_index: 4,
        row: 1,
        col: 1,
    };
    let hash = target_hash(&before, &target).unwrap();
    let batch = OperationBatch {
        base_hash: None,
        ops: ops(
            json!([{ "op": "docx_set_table_cell_text", "block_index": 4, "row": 1, "col": 1, "new_text": "١٢\nrevised", "expected_hash": hash }]),
        ),
    };
    let out = apply_operations(&before, &batch).unwrap();
    assert_eq!(texts(&out.bytes)[4], "Q1\t10\nQ2\t١٢\nrevised");
    let err = apply_operations(&out.bytes, &batch).unwrap_err();
    assert_eq!(err.code, RefusalCode::StaleHash);
    assert_only_document_changed(&before, &out.bytes);
}

#[test]
fn block_hashes_guard_every_paragraph_operation() {
    let before = docx(false);
    let hash = target_hash(&before, &Target::Block { block_index: 2 }).unwrap();
    let out = apply_operations(
        &before,
        &OperationBatch {
            base_hash: None,
            ops: ops(json!([{ "op": "docx_replace_paragraph_text", "block_index": 2, "new_text": "المخاطر", "expected_hash": hash }])),
        },
    )
    .unwrap();
    assert_eq!(texts(&out.bytes)[2], "المخاطر");
    // The document's text is UTF-8 in the XML, never escaped.
    assert!(entry_text(&out.bytes, "word/document.xml").contains("<w:t>المخاطر</w:t>"));
    let other = target_hash(&out.bytes, &Target::Block { block_index: 2 }).unwrap();
    assert_ne!(hash, other);
}

// -- full table cells for editors -------------------------------------------

/// A `w:tbl` whose cell `(r, c)` holds `cell(r, c)` (`\n` separates its
/// paragraphs).
fn table_xml(rows: usize, cols: usize, cell: impl Fn(usize, usize) -> String) -> String {
    let mut x = String::from("<w:tbl><w:tblPr/>");
    for r in 0..rows {
        x.push_str("<w:tr>");
        for c in 0..cols {
            x.push_str("<w:tc>");
            for line in cell(r, c).split('\n') {
                x.push_str(&format!(
                    "<w:p><w:r><w:t xml:space=\"preserve\">{line}</w:t></w:r></w:p>"
                ));
            }
            x.push_str("</w:tc>");
        }
        x.push_str("</w:tr>");
    }
    x.push_str("</w:tbl>");
    x
}

/// The fixture document with its table (block 4) replaced by `tables`.
fn docx_with_tables(tables: &[String]) -> Vec<u8> {
    zip_of(&edit(docx_parts(false), "word/document.xml", |d| {
        let start = d.find("<w:tbl>").unwrap();
        let end = d.find("</w:tbl>").unwrap() + "</w:tbl>".len();
        format!("{}{}{}", &d[..start], tables.concat(), &d[end..])
    }))
}

fn full(bytes: &[u8]) -> pill_office::DocumentSummary {
    pill_office::inspect_document_with_options(
        bytes,
        &pill_office::PackageLimits::default(),
        pill_office::InspectOptions { full_tables: true },
    )
    .unwrap()
    .document
    .unwrap()
}

/// 120 characters, none of them repeated in a row (so a cut is visible).
fn long_cell() -> String {
    let s: String = (0..120)
        .map(|k| char::from(b'a' + (k % 26) as u8))
        .collect();
    assert_eq!(s.chars().count(), 120);
    s
}

fn seven_by_eight(cell: impl Fn(usize, usize) -> Option<String>) -> String {
    table_xml(7, 8, |r, c| {
        cell(r, c).unwrap_or_else(|| format!("r{r}c{c}"))
    })
}

fn board_table() -> String {
    let long = long_cell();
    seven_by_eight(move |r, c| match (r, c) {
        (6, 0) => Some("Nile".into()),
        (6, 7) => Some(long.clone()),
        (2, 3) => Some("Line one\nLine two".into()),
        _ => None,
    })
}

#[test]
fn full_tables_give_every_cell_and_the_default_stays_compact() {
    let bytes = docx_with_tables(&[board_table()]);

    // The default (an agent's `deliverable_inspect`): the 5 × 6 × 80
    // preview only, and no `cells` key in its JSON.
    let compact = inspect_docx(&bytes).unwrap();
    let t = &compact.tables[0];
    assert_eq!((t.block_index, t.rows, t.cols), (4, 7, 8));
    assert_eq!(t.preview.len(), 5);
    assert!(t.preview.iter().all(|r| r.len() == 6));
    assert_eq!(t.cells, None);
    assert!(!t.cells_truncated);
    let json = serde_json::to_value(&compact).unwrap();
    let keys = json["tables"][0].as_object().unwrap();
    assert!(
        !keys.contains_key("cells")
            && !keys.contains_key("cells_truncated")
            && !keys.contains_key("cut_cells"),
        "{json}"
    );
    let engine = pill_office::inspect_document(&bytes).unwrap();
    assert_eq!(engine.document.unwrap().tables[0].cells, None);

    // An editor's: every row and column, every character, the preview
    // unchanged.
    let doc = full(&bytes);
    let t = &doc.tables[0];
    assert_eq!(t.preview, compact.tables[0].preview);
    assert!(!t.cells_truncated);
    assert!(t.cut_cells.is_empty());
    let cells = t.cells.as_ref().expect("full tables give cells");
    assert_eq!(cells.len(), 7);
    assert!(cells.iter().all(|r| r.len() == 8));
    assert_eq!(cells[6][0], "Nile");
    assert_eq!(cells[6][7], long_cell());
    assert_eq!(cells[6][7].chars().count(), 120);
    assert_eq!(cells[2][3], "Line one\nLine two");
    assert_eq!(cells[0][0], "r0c0");
    assert_eq!(cells[5][6], "r5c6");
    // The rest of the summary is the compact one's.
    assert_eq!(doc.blocks, compact.blocks);
    // Old JSON (no `cells`) still reads.
    let mut old = serde_json::to_value(&compact).unwrap();
    old["tables"][0].as_object_mut().unwrap().remove("cells");
    let back: pill_office::DocumentSummary = serde_json::from_value(old).unwrap();
    assert_eq!(back.tables[0].cells, None);
}

#[test]
fn full_cells_are_the_expect_text_of_row_six_and_a_long_cell() {
    let before = docx_with_tables(&[board_table()]);
    let inspection = pill_office::inspect_document_with_options(
        &before,
        &pill_office::PackageLimits::default(),
        pill_office::InspectOptions { full_tables: true },
    )
    .unwrap();
    let cells = inspection.document.as_ref().unwrap().tables[0]
        .cells
        .clone()
        .unwrap();
    // The preview's cut text is not the cell's: it is refused.
    let cut: String = cells[6][7].chars().take(80).collect();
    let err = apply_patches(
        &before,
        &ops(json!([{ "op": "docx_set_table_cell_text", "block_index": 4, "row": 6, "col": 7, "expect_text": cut, "new_text": "x" }])),
    )
    .unwrap_err();
    assert!(refused(err).contains("cell 6/7 reads"));

    // The full text is: edit row 6 (past the preview), the 120-character
    // cell and a two-paragraph cell, each by its exact `expect_text`.
    let replacement: String = "ب".repeat(130);
    let batch = OperationBatch {
        base_hash: Some(inspection.base_hash.clone()),
        ops: ops(json!([
            { "op": "docx_set_table_cell_text", "block_index": 4, "row": 6, "col": 0, "expect_text": cells[6][0], "new_text": "Nile Delta" },
            { "op": "docx_set_table_cell_text", "block_index": 4, "row": 6, "col": 7, "expect_text": cells[6][7], "new_text": replacement },
            { "op": "docx_set_table_cell_text", "block_index": 4, "row": 2, "col": 3, "expect_text": cells[2][3], "new_text": "Line one\nLine 2" },
        ])),
    };
    let out = apply_operations(&before, &batch).unwrap();
    assert_only_document_changed(&before, &out.bytes);

    let after = full(&out.bytes);
    let t = &after.tables[0];
    assert_eq!((t.rows, t.cols), (7, 8));
    let now = t.cells.as_ref().unwrap();
    assert_eq!(now[6][0], "Nile Delta");
    assert_eq!(now[6][7], replacement);
    assert_eq!(now[6][7].chars().count(), 130);
    assert_eq!(now[2][3], "Line one\nLine 2");
    // Every other cell is as it was.
    for (r, row) in cells.iter().enumerate() {
        for (c, text) in row.iter().enumerate() {
            if ![(6, 0), (6, 7), (2, 3)].contains(&(r, c)) {
                assert_eq!(&now[r][c], text, "cell {r}/{c}");
            }
        }
    }
    // Lossless both ways: the edited cells' text is their next
    // `expect_text`, and writing the originals back restores the cells.
    let back = apply_patches(
        &out.bytes,
        &ops(json!([
            { "op": "docx_set_table_cell_text", "block_index": 4, "row": 6, "col": 0, "expect_text": now[6][0], "new_text": cells[6][0] },
            { "op": "docx_set_table_cell_text", "block_index": 4, "row": 6, "col": 7, "expect_text": now[6][7], "new_text": cells[6][7] },
            { "op": "docx_set_table_cell_text", "block_index": 4, "row": 2, "col": 3, "expect_text": now[2][3], "new_text": cells[2][3] },
        ])),
    )
    .unwrap();
    assert_eq!(full(&back.bytes).tables[0].cells.as_ref(), Some(&cells));
    let doc = entry_text(&back.bytes, "word/document.xml");
    assert!(doc.contains(&format!(">{}</w:t>", long_cell())), "{doc}");
}

#[test]
fn full_cells_are_bounded_and_say_when_cut() {
    use pill_office::docx::{EDITOR_MAX_CELL_CHARS, EDITOR_MAX_TABLE_COLS, EDITOR_MAX_TABLE_ROWS};
    // Multi-byte characters: the cut falls on a character, not a byte.
    let huge = "é".repeat(EDITOR_MAX_CELL_CHARS + 5);
    let exact = "ش".repeat(EDITOR_MAX_CELL_CHARS);
    let wide = table_xml(1, EDITOR_MAX_TABLE_COLS + 1, |_, c| format!("c{c}"));
    let tall = table_xml(EDITOR_MAX_TABLE_ROWS + 1, 1, |r, _| format!("r{r}"));
    let long = table_xml(1, 2, |_, c| if c == 0 { huge.clone() } else { "ok".into() });
    let fits = table_xml(1, 1, |_, _| exact.clone());
    let p = "<w:p><w:r><w:t>between</w:t></w:r></w:p>".to_string();
    let bytes = docx_with_tables(&[wide, p.clone(), tall, p.clone(), long, p, fits]);
    let doc = full(&bytes);
    assert_eq!(doc.tables.len(), 4);

    let wide = &doc.tables[0];
    assert_eq!(wide.cols, EDITOR_MAX_TABLE_COLS + 1);
    assert!(wide.cells_truncated);
    // A row or column cut leaves every shown cell whole.
    assert!(wide.cut_cells.is_empty());
    let cells = wide.cells.as_ref().unwrap();
    assert_eq!(cells[0].len(), EDITOR_MAX_TABLE_COLS);
    assert_eq!(
        cells[0][EDITOR_MAX_TABLE_COLS - 1],
        format!("c{}", EDITOR_MAX_TABLE_COLS - 1)
    );

    let tall = &doc.tables[1];
    assert_eq!(tall.rows, EDITOR_MAX_TABLE_ROWS + 1);
    assert!(tall.cells_truncated);
    assert!(tall.cut_cells.is_empty());
    assert_eq!(tall.cells.as_ref().unwrap().len(), EDITOR_MAX_TABLE_ROWS);

    let long = &doc.tables[2];
    assert!(long.cells_truncated);
    // The cut cell, and only it, is named (read-only in the editor).
    assert_eq!(long.cut_cells, vec![[0, 0]]);
    let json = serde_json::to_value(long).unwrap();
    assert_eq!(json["cut_cells"], json!([[0, 0]]));
    let cells = long.cells.as_ref().unwrap();
    assert_eq!(cells[0][0], "é".repeat(EDITOR_MAX_CELL_CHARS));
    assert_eq!(cells[0][1], "ok");

    // Exactly at the bound is whole, not cut.
    let fits = &doc.tables[3];
    assert!(!fits.cells_truncated);
    assert!(fits.cut_cells.is_empty());
    assert_eq!(fits.cells.as_ref().unwrap()[0][0], exact);
    let json = serde_json::to_value(fits).unwrap();
    assert!(!json.as_object().unwrap().contains_key("cells_truncated"));
    assert!(!json.as_object().unwrap().contains_key("cut_cells"));

    // A compact inspection names no cut cells.
    let compact = inspect_docx(&bytes).unwrap();
    assert!(compact.tables.iter().all(|t| t.cut_cells.is_empty()));
    let json = serde_json::to_value(&compact).unwrap();
    assert!(json["tables"]
        .as_array()
        .unwrap()
        .iter()
        .all(|t| t.get("cut_cells").is_none()));

    // The cut cell's shown text is not its expect_text: refused.
    let shown = &doc.tables[2].cells.as_ref().unwrap()[0][0];
    let err = apply_patches(
        &bytes,
        &ops(json!([{ "op": "docx_set_table_cell_text", "block_index": doc.tables[2].block_index, "row": 0, "col": 0, "expect_text": shown, "new_text": "x" }])),
    )
    .unwrap_err();
    assert!(refused(err).contains("cell 0/0 reads"));
}
