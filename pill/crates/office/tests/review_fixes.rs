//! Regression tests for Step 2 Review 1 (`waves/active #18229`) and the
//! Step 3 audit (`#18255`): each repro, turned into a test that holds the
//! fixed behaviour.

mod common;

use std::io::{Cursor, Read};

use common::*;
use pill_office::{
    apply_operations, apply_patches, apply_patches_with_limits, audit_package, blank_docx,
    blank_pptx, blank_xlsx, inspect_docx, inspect_pptx, OfficePatch, OperationBatch, PackageLimits,
    PatchError, RefusalCode,
};
use serde_json::json;

fn ops(v: serde_json::Value) -> Vec<OfficePatch> {
    serde_json::from_value(v).unwrap()
}

/// A package's entries, to edit and zip again.
fn parts_of(bytes: &[u8]) -> Parts {
    let mut a = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
    (0..a.len())
        .map(|i| {
            let mut f = a.by_index(i).unwrap();
            let mut v = Vec::new();
            f.read_to_end(&mut v).unwrap();
            (f.name().unwrap().to_string(), v)
        })
        .collect()
}

fn refused(err: PatchError) -> String {
    match err {
        PatchError::Unsupported { reason, .. }
        | PatchError::PreconditionFailed { reason, .. }
        | PatchError::InvalidPatch { reason, .. } => reason,
        other => panic!("expected a refusal, got {other:?}"),
    }
}

/// A blank workbook whose first sheet holds `data` (and `extra` after it).
fn book(data: &str, extra: &str) -> Vec<u8> {
    let parts = edit(parts_of(&blank_xlsx()), "xl/worksheets/sheet1.xml", |s| {
        s.replace(
            "<sheetData/>",
            &format!("<sheetData>{data}</sheetData>{extra}"),
        )
    });
    zip_of(&parts)
}

fn shift(op: &str, at: serde_json::Value, count: u32) -> Vec<OfficePatch> {
    let key = if op.ends_with("rows") { "row" } else { "col" };
    ops(json!([{ "op": op, "sheet": { "index": 0 }, key: at, "count": count }]))
}

// -- P1-1: array formulas and data tables -----------------------------------

const ARRAY_ROWS: &str = r#"<row r="1"><c r="A1"><v>1</v></c></row><row r="2"><c r="A2"><v>2</v></c><c r="B2"><f t="array" ref="B2:B4">A1:A3*10</f><v>10</v></c></row><row r="3"><c r="A3"><v>3</v></c><c r="B3"><v>20</v></c></row><row r="4"><c r="B4"><v>30</v></c></row><row r="5"><c r="A5"><v>5</v></c></row>"#;

#[test]
fn r1_deleting_an_array_anchor_row_is_refused() {
    let b = book(ARRAY_ROWS, "");
    let err = apply_patches(&b, &shift("xlsx_delete_rows", json!(2), 1)).unwrap_err();
    assert!(refused(err).contains("array formula over B2:B4"));
    // Deleting the whole block with its anchor is fine.
    let out = apply_patches(&b, &shift("xlsx_delete_rows", json!(2), 3)).unwrap();
    let sheet = entry_text(&out.bytes, "xl/worksheets/sheet1.xml");
    assert!(!sheet.contains("t=\"array\""), "{sheet}");
    assert!(
        sheet.contains(r#"<row r="2"><c r="A2"><v>5</v></c></row>"#),
        "{sheet}"
    );
}

#[test]
fn r1b_deleting_an_array_anchor_column_is_refused() {
    let data = r#"<row r="1"><c r="A1"><v>1</v></c></row><row r="2"><c r="B2"><f t="array" ref="B2:D2">A1*{1,2,3}</f><v>1</v></c><c r="C2"><v>2</v></c><c r="D2"><v>3</v></c></row>"#;
    let b = book(data, "");
    let err = apply_patches(&b, &shift("xlsx_delete_cols", json!("B"), 1)).unwrap_err();
    assert!(refused(err).contains("array formula over B2:D2"));
    let err = apply_patches(&b, &shift("xlsx_delete_cols", json!("C"), 1)).unwrap_err();
    assert!(refused(err).contains("array formula over B2:D2"));
    assert!(apply_patches(&b, &shift("xlsx_delete_cols", json!("B"), 3)).is_ok());
}

#[test]
fn a_data_table_in_deleted_rows_is_refused() {
    let data = r#"<row r="1"><c r="A1"><v>1</v></c></row><row r="2"><c r="B2"><f t="dataTable" ref="B2:B3" dt2D="0" dtr="0" r1="A1"/><v>1</v></c></row>"#;
    let err = apply_patches(&book(data, ""), &shift("xlsx_delete_rows", json!(2), 1)).unwrap_err();
    assert!(refused(err).contains("data table"));
}

// -- P2-1: <cols> keeps formatting left of an insert -------------------------

#[test]
fn r2_column_widths_left_of_an_insert_stay() {
    let b = zip_of(&edit(
        parts_of(&book(r#"<row r="1"><c r="A1"><v>1</v></c></row>"#, "")),
        "xl/worksheets/sheet1.xml",
        |s| {
            s.replace(
                "<sheetData>",
                r#"<cols><col min="1" max="16384" width="20" customWidth="1"/></cols><sheetData>"#,
            )
        },
    ));
    let out = apply_patches(&b, &shift("xlsx_insert_cols", json!("C"), 1)).unwrap();
    let sheet = entry_text(&out.bytes, "xl/worksheets/sheet1.xml");
    assert!(
        sheet.contains(r#"<col min="1" max="16384" width="20" customWidth="1"/>"#),
        "{sheet}"
    );
}

#[test]
fn r2b_a_hidden_tail_stays_hidden_where_it_was() {
    let b = zip_of(&edit(
        parts_of(&book(r#"<row r="1"><c r="A1"><v>1</v></c></row>"#, "")),
        "xl/worksheets/sheet1.xml",
        |s| {
            s.replace(
                "<sheetData>",
                r#"<cols><col min="10" max="16384" hidden="1"/></cols><sheetData>"#,
            )
        },
    ));
    let out = apply_patches(&b, &shift("xlsx_insert_cols", json!("L"), 1)).unwrap();
    let sheet = entry_text(&out.bytes, "xl/worksheets/sheet1.xml");
    assert!(
        sheet.contains(r#"<col min="10" max="16384" hidden="1"/>"#),
        "{sheet}"
    );
    // Inserting before the hidden block moves it right.
    let out = apply_patches(&b, &shift("xlsx_insert_cols", json!("B"), 2)).unwrap();
    let sheet = entry_text(&out.bytes, "xl/worksheets/sheet1.xml");
    assert!(
        sheet.contains(r#"<col min="12" max="16384" hidden="1"/>"#),
        "{sheet}"
    );
}

// -- P2-2: unknown fields fail closed ------------------------------------------

#[test]
fn r3_misspelled_preconditions_are_refused() {
    for bad in [
        json!({ "op": "xlsx_set_cell_value", "sheet": { "index": 0 }, "cell": "A1", "value": { "type": "number", "value": 1 }, "expected_hsh": "00" }),
        json!({ "op": "xlsx_set_cell", "sheet": { "index": 0 }, "cell": "A1", "value": { "type": "number", "value": 1 }, "expect": { "valu": 1 } }),
        json!({ "op": "docx_set_run_format", "block_index": 0, "format": { "bold": true, "bolt": true } }),
        json!({ "op": "expect_hash", "target": { "kind": "block", "block_index": 0, "para": 1 }, "hash": "00" }),
    ] {
        assert!(
            serde_json::from_value::<OfficePatch>(bad.clone()).is_err(),
            "{bad}"
        );
    }
    let err = OperationBatch::from_json(
        &json!({ "base_hsh": "00", "ops": [{ "op": "xlsx_add_sheet", "name": "X" }] }).to_string(),
    )
    .unwrap_err();
    assert_eq!(err.code, RefusalCode::Invalid);
    let err = OperationBatch::from_json(
        &json!([{ "op": "xlsx_add_sheet", "name": "X", "expected_hsh": "00" }]).to_string(),
    )
    .unwrap_err();
    assert_eq!(err.code, RefusalCode::Invalid);
    // The legacy shapes still read.
    assert!(serde_json::from_value::<OfficePatch>(json!({ "op": "xlsx_set_cell", "sheet": { "name": "S" }, "cell": "A1", "value": { "type": "number", "value": 1 }, "expect": { "value": { "type": "number", "value": 2 } } })).is_ok());
}

// -- M-R4: the engine reads its own verified result ---------------------------

#[test]
fn r4_a_highly_compressible_edit_is_not_refused_by_the_engine() {
    let before = blank_docx();
    // Two-byte characters: the part passes the 1 MiB size above which the
    // compression-ratio bound applies, and compresses about 1,000 to 1.
    let text = "ب".repeat(1_000_000);
    let batch = OperationBatch {
        base_hash: None,
        ops: ops(json!([{ "op": "docx_insert_paragraph_after", "block_index": 0, "text": text }])),
    };
    let out = apply_operations(&before, &batch).unwrap();
    assert!(!out.changes.changes.is_empty());
    // What the engine writes re-opens under the default limits (the full
    // ratio bound included): the repetitive part was stored, not deflated.
    let audit = audit_package(&out.bytes).unwrap();
    assert_eq!(audit.kind, pill_office::OfficeKind::Docx);
    pill_office::inspect_document(&out.bytes).unwrap();
    let again = OperationBatch {
        base_hash: Some(out.result_hash.clone()),
        ops: ops(
            json!([{ "op": "docx_insert_paragraph_after", "block_index": 0, "text": "next" }]),
        ),
    };
    let out2 = apply_operations(&out.bytes, &again).unwrap();
    audit_package(&out2.bytes).unwrap();
    let mut a = zip::ZipArchive::new(Cursor::new(out.bytes.as_slice())).unwrap();
    let f = a.by_name("word/document.xml").unwrap();
    assert_eq!(f.compression(), zip::CompressionMethod::Stored);
}

#[test]
fn r4_repetitive_rows_re_open_under_default_limits() {
    // Many identical cells: a worksheet that deflates far past 100 to 1.
    let mut list = Vec::new();
    for r in 1..=900 {
        list.push(json!({ "op": "xlsx_set_cell_value", "sheet": { "index": 0 }, "cell": format!("A{r}"), "value": { "type": "text", "value": format!("{r}{}", "x".repeat(2000)) } }));
    }
    let batch = OperationBatch {
        base_hash: None,
        ops: ops(json!(list)),
    };
    let out = apply_operations(&blank_xlsx(), &batch).unwrap();
    audit_package(&out.bytes).unwrap();
    pill_office::inspect_document(&out.bytes).unwrap();
}

#[test]
fn r4_small_edits_stay_deflated() {
    let out = apply_operations(
        &blank_docx(),
        &OperationBatch {
            base_hash: None,
            ops: ops(
                json!([{ "op": "docx_insert_paragraph_after", "block_index": 0, "text": "hello" }]),
            ),
        },
    )
    .unwrap();
    let mut a = zip::ZipArchive::new(Cursor::new(out.bytes.as_slice())).unwrap();
    let f = a.by_name("word/document.xml").unwrap();
    assert_eq!(f.compression(), zip::CompressionMethod::Deflated);
}

#[test]
fn r4_a_result_over_the_limits_is_a_typed_refusal() {
    // A caller's limits the result cannot meet (one entry more than the
    // package holds): refused, never written.
    let before = blank_xlsx();
    let limits = PackageLimits {
        max_entries: entry_names(&before).len(),
        ..PackageLimits::default()
    };
    let err = pill_office::apply_operations_with_limits(
        &before,
        &OperationBatch {
            base_hash: None,
            ops: ops(json!([{ "op": "xlsx_add_sheet", "name": "More" }])),
        },
        &limits,
    )
    .unwrap_err();
    assert_eq!(err.code, RefusalCode::LimitExceeded, "{err:?}");
}

// -- #18369 follow-ups -----------------------------------------------------------

#[test]
fn a_duplicated_slide_keeps_percent_encoded_and_fragment_targets() {
    let parts = edit(pptx_parts(), "ppt/slides/_rels/slide1.xml.rels", |s| {
        s.replace("../media/image1.png", "../media/image%31.png")
    });
    let before = zip_of(&parts);
    let names_before = entry_names(&before);
    let out = apply_patches(
        &before,
        &ops(json!([{ "op": "pptx_duplicate_slide", "slide_index": 0 }])),
    )
    .unwrap();
    let added: Vec<String> = entry_names(&out.bytes)
        .into_iter()
        .filter(|n| !names_before.contains(n) && n.starts_with("ppt/slides/_rels/"))
        .collect();
    assert_eq!(added.len(), 1, "{added:?}");
    let rels = entry_text(&out.bytes, &added[0]);
    assert!(rels.contains("../media/image%31.png"), "{rels}");
}

#[test]
fn a_retargeted_relationship_keeps_its_fragment() {
    // Review 2 m3: a target `retarget_rels` actually rewrites. The notes
    // page's link back to its slide, with a fragment, is swapped to the
    // copy (`../slides/slide1.xml#notes` -> `../slides/slide3.xml#notes`):
    // the new target is worked out afresh and the fragment carried over.
    let parts = edit(
        pptx_parts(),
        "ppt/notesSlides/_rels/notesSlide1.xml.rels",
        |s| {
            s.replace(
                r#"Target="../slides/slide1.xml""#,
                r#"Target="../slides/slide1.xml#notes""#,
            )
        },
    );
    let before = zip_of(&parts);
    assert!(
        entry_text(&before, "ppt/notesSlides/_rels/notesSlide1.xml.rels")
            .contains(r#"Target="../slides/slide1.xml#notes""#)
    );
    let out = apply_patches(
        &before,
        &ops(json!([{ "op": "pptx_duplicate_slide", "slide_index": 0 }])),
    )
    .unwrap();
    let rels = entry_text(&out.bytes, "ppt/notesSlides/_rels/notesSlide2.xml.rels");
    assert!(
        rels.contains(r#"Target="../slides/slide3.xml#notes""#),
        "{rels}"
    );
    assert!(!rels.contains("slide1.xml"), "{rels}");
    // The original's notes are left as written.
    let original = entry_text(&out.bytes, "ppt/notesSlides/_rels/notesSlide1.xml.rels");
    assert!(
        original.contains(r#"Target="../slides/slide1.xml#notes""#),
        "{original}"
    );
}

#[test]
fn a_slide_moved_to_another_folder_keeps_its_targets_fragment() {
    // A hyperlink to a slide inside the deck, with a fragment: the
    // duplicated slide's own copy still resolves the same part, so it
    // stays as written; nothing is percent-decoded or loses its fragment.
    let parts = edit(pptx_parts(), "ppt/slides/_rels/slide1.xml.rels", |s| {
        s.replace(
            "</Relationships>",
            r#"<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slide2.xml#title"/></Relationships>"#,
        )
    });
    let before = zip_of(&parts);
    let names_before = entry_names(&before);
    let out = apply_patches(
        &before,
        &ops(json!([{ "op": "pptx_duplicate_slide", "slide_index": 0 }])),
    )
    .unwrap();
    let added: Vec<String> = entry_names(&out.bytes)
        .into_iter()
        .filter(|n| !names_before.contains(n) && n.starts_with("ppt/slides/_rels/"))
        .collect();
    assert_eq!(added.len(), 1, "{added:?}");
    let rels = entry_text(&out.bytes, &added[0]);
    assert!(rels.contains(r#"Target="slide2.xml#title""#), "{rels}");
}

#[test]
fn r4_a_stricter_ratio_bound_is_written_under_not_refused() {
    // A caller whose bound is 50:1 gets entries stored past 40:1, so the
    // result meets its own limits rather than being refused.
    let limits = PackageLimits {
        max_compression_ratio: 50.0,
        ..PackageLimits::default()
    };
    let out = pill_office::apply_operations_with_limits(
        &blank_docx(),
        &OperationBatch {
            base_hash: None,
            ops: ops(json!([{ "op": "docx_insert_paragraph_after", "block_index": 0, "text": "ب".repeat(1_000_000) }])),
        },
        &limits,
    )
    .unwrap();
    pill_office::audit_package_with_limits(&out.bytes, &limits).unwrap();
}

#[test]
fn deleting_a_paragraph_with_custom_xml_range_ends_is_refused() {
    for marker in [
        r#"<w:customXmlInsRangeEnd w:id="1"/>"#,
        r#"<w:customXmlDelRangeEnd w:id="1"/>"#,
        r#"<w:customXmlMoveFromRangeStart w:id="1" w:author="a"/>"#,
        r#"<w:customXmlMoveFromRangeEnd w:id="1"/>"#,
        r#"<w:customXmlMoveToRangeStart w:id="1" w:author="a"/>"#,
        r#"<w:customXmlMoveToRangeEnd w:id="1"/>"#,
    ] {
        let b = doc_with(&format!(
            r#"<w:p>{marker}<w:r><w:t>Gone</w:t></w:r></w:p><w:p><w:r><w:t>Kept</w:t></w:r></w:p>"#
        ));
        let err = apply_patches(
            &b,
            &ops(
                json!([{ "op": "docx_delete_paragraph", "block_index": 0, "expect_text": "Gone" }]),
            ),
        )
        .unwrap_err();
        assert!(refused(err).contains("tracked"), "{marker}");
    }
}

#[test]
fn a_video_shape_is_counted_once_as_media() {
    let video = r#"<p:pic><p:nvPicPr><p:cNvPr id="9" name="Video 1"><a:hlinkClick r:id="" action="ppaction://media"/></p:cNvPr><p:cNvPicPr/><p:nvPr><a:videoFile r:link="rId8"/><p:extLst><p:ext uri="{DAA4B4D4-6D71-4841-9C94-3DE7FCFB9230}"><p14:media xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main" r:embed="rId9"/></p:ext></p:extLst></p:nvPr></p:nvPicPr><p:blipFill><a:blip r:embed="rId3"/></p:blipFill><p:spPr/></p:pic>"#;
    let parts = edit(pptx_parts(), "ppt/slides/slide2.xml", |s| {
        s.replace("</p:spTree>", &format!("{video}</p:spTree>"))
    });
    let parts = edit(parts, "ppt/slides/_rels/slide2.xml.rels", |s| {
        s.replace(
            "</Relationships>",
            r#"<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/><Relationship Id="rId8" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/video" Target="../media/image1.png"/><Relationship Id="rId9" Type="http://schemas.microsoft.com/office/2007/relationships/media" Target="../media/image1.png"/></Relationships>"#,
        )
    });
    let caps = pill_office::inspect_capabilities(&zip_of(&parts)).unwrap();
    let media = caps
        .features
        .iter()
        .find(|f| f.feature == "media")
        .expect("media");
    assert_eq!(media.count, 1, "{media:?}");
}

// -- P2-3: field results -------------------------------------------------------

const FIELD: &str = r#"<w:p><w:r><w:t xml:space="preserve">Page </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>3</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>"#;

fn doc_with(body: &str) -> Vec<u8> {
    zip_of(&edit(parts_of(&blank_docx()), "word/document.xml", |s| {
        s.replace("<w:body><w:p/>", &format!("<w:body>{body}"))
    }))
}

#[test]
fn d1_field_results_are_not_edited() {
    let b = doc_with(FIELD);
    assert_eq!(inspect_docx(&b).unwrap().blocks[0].text, "Page 3");
    for op in [
        json!({ "op": "docx_replace_text_range", "block_index": 0, "start": 5, "end": 6, "expect_text": "3", "new_text": "4" }),
        json!({ "op": "docx_replace_text_range", "block_index": 0, "start": 6, "end": 6, "expect_text": "", "new_text": " of 10" }),
        json!({ "op": "docx_set_run_format", "block_index": 0, "start": 5, "end": 6, "format": { "bold": true } }),
        json!({ "op": "docx_replace_text_range", "block_index": 0, "start": 0, "end": 6, "expect_text": "Page 3", "new_text": "x" }),
    ] {
        let err = apply_patches(&b, &ops(json!([op.clone()]))).unwrap_err();
        assert!(
            matches!(err, PatchError::Unsupported { .. }),
            "{op}: {err:?}"
        );
    }
    // Text before the field stays editable.
    let out = apply_patches(&b, &ops(json!([{ "op": "docx_replace_text_range", "block_index": 0, "start": 0, "end": 4, "expect_text": "Page", "new_text": "Seite" }]))).unwrap();
    assert_eq!(inspect_docx(&out.bytes).unwrap().blocks[0].text, "Seite 3");
}

#[test]
fn a_field_spanning_paragraphs_guards_the_paragraphs_inside() {
    let body = r#"<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>TOC \o "1-3"</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Intro</w:t></w:r></w:p><w:p><w:r><w:t>Chapter 1</w:t></w:r></w:p><w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p><w:p><w:r><w:t>Body</w:t></w:r></w:p>"#;
    let b = doc_with(body);
    let err = apply_patches(&b, &ops(json!([{ "op": "docx_replace_text_range", "block_index": 1, "start": 0, "end": 7, "expect_text": "Chapter", "new_text": "Part" }]))).unwrap_err();
    assert!(matches!(err, PatchError::Unsupported { .. }), "{err:?}");
    let err = apply_patches(&b, &ops(json!([{ "op": "docx_delete_paragraph", "block_index": 1, "expect_text": "Chapter 1" }]))).unwrap_err();
    assert!(refused(err).contains("field"));
    assert!(apply_patches(&b, &ops(json!([{ "op": "docx_replace_text_range", "block_index": 3, "start": 0, "end": 4, "expect_text": "Body", "new_text": "Text" }]))).is_ok());
}

// -- P2-4 ----------------------------------------------------------------------

#[test]
fn d2_a_hash_without_a_block_is_refused() {
    let err = apply_patches(
        &blank_docx(),
        &ops(json!([{ "op": "docx_insert_paragraph_after", "text": "x", "expected_hash": "0".repeat(64) }])),
    )
    .unwrap_err();
    assert!(matches!(err, PatchError::InvalidPatch { .. }), "{err:?}");
}

// -- P2-5 ----------------------------------------------------------------------

#[test]
fn d6_locked_and_bound_inline_controls_are_not_deleted() {
    for pr in [
        r#"<w:lock w:val="sdtLocked"/>"#,
        r#"<w:dataBinding w:xpath="/a" w:storeItemID="{1}"/>"#,
    ] {
        let body = format!(
            r#"<w:p><w:sdt><w:sdtPr>{pr}</w:sdtPr><w:sdtContent><w:r><w:t>Kept</w:t></w:r></w:sdtContent></w:sdt></w:p><w:p><w:r><w:t>Other</w:t></w:r></w:p>"#
        );
        let err = apply_patches(
            &doc_with(&body),
            &ops(
                json!([{ "op": "docx_delete_paragraph", "block_index": 0, "expect_text": "Kept" }]),
            ),
        )
        .unwrap_err();
        assert!(refused(err).contains("content control"));
    }
    let body = r#"<w:p><w:moveFromRangeStart w:id="9" w:author="A" w:name="m"/><w:r><w:t>Moved</w:t></w:r><w:moveFromRangeEnd w:id="9"/></w:p><w:p><w:r><w:t>Other</w:t></w:r></w:p>"#;
    let err = apply_patches(
        &doc_with(body),
        &ops(json!([{ "op": "docx_delete_paragraph", "block_index": 0, "expect_text": "Moved" }])),
    )
    .unwrap_err();
    assert!(refused(err).contains("tracked"));
}

// -- P2-6 ----------------------------------------------------------------------

#[test]
fn table_cells_with_revisions_or_merge_continuations_are_refused() {
    let table =
        |cell: &str| format!(r#"<w:tbl><w:tblPr/><w:tr><w:tc>{cell}</w:tc></w:tr></w:tbl><w:p/>"#);
    let cases = [
        r#"<w:p><w:pPr><w:jc w:val="left"/><w:pPrChange w:id="1" w:author="A"><w:pPr/></w:pPrChange></w:pPr><w:r><w:t>x</w:t></w:r></w:p>"#,
        r#"<w:p><w:r><w:rPr><w:b/><w:rPrChange w:id="2" w:author="A"><w:rPr/></w:rPrChange></w:rPr><w:t>x</w:t></w:r></w:p>"#,
        r#"<w:tcPr><w:vMerge/></w:tcPr><w:p><w:r><w:t>x</w:t></w:r></w:p>"#,
        r#"<w:tcPr><w:cellIns w:id="3" w:author="A"/></w:tcPr><w:p><w:r><w:t>x</w:t></w:r></w:p>"#,
    ];
    for cell in cases {
        let err = apply_patches(
            &doc_with(&table(cell)),
            &ops(json!([{ "op": "docx_set_table_cell_text", "block_index": 0, "row": 0, "col": 0, "expect_text": "x", "new_text": "y\nz" }])),
        )
        .unwrap_err();
        assert!(
            matches!(err, PatchError::Unsupported { .. }),
            "{cell}: {err:?}"
        );
    }
    // A merge's first cell is fine.
    let ok =
        table(r#"<w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>x</w:t></w:r></w:p>"#);
    assert!(apply_patches(&doc_with(&ok), &ops(json!([{ "op": "docx_set_table_cell_text", "block_index": 0, "row": 0, "col": 0, "expect_text": "x", "new_text": "y" }]))).is_ok());
}

#[test]
fn text_in_an_empty_paragraph_does_not_take_the_marks_revision() {
    let body = r#"<w:p><w:pPr><w:rPr><w:b/><w:rPrChange w:id="4" w:author="A"><w:rPr/></w:rPrChange></w:rPr></w:pPr></w:p>"#;
    let out = apply_patches(&doc_with(body), &ops(json!([{ "op": "docx_replace_text_range", "block_index": 0, "start": 0, "end": 0, "expect_text": "", "new_text": "New" }]))).unwrap();
    let doc = entry_text(&out.bytes, "word/document.xml");
    assert!(
        doc.contains(r#"<w:r><w:rPr><w:b/></w:rPr><w:t>New</w:t></w:r>"#),
        "{doc}"
    );
    assert_eq!(
        doc.matches("rPrChange").count(),
        2,
        "only the mark keeps its revision"
    );
}

// -- P1-2: a damaged slide list --------------------------------------------------

fn deck_with_presentation(f: impl Fn(&str) -> String) -> Vec<u8> {
    zip_of(&edit(parts_of(&blank_pptx()), "ppt/presentation.xml", f))
}

#[test]
fn p1_2_a_dangling_slide_entry_refuses_instead_of_panicking() {
    let b = deck_with_presentation(|s| {
        s.replace(
            r#"<p:sldId id="256" r:id="rId2"/>"#,
            r#"<p:sldId id="256" r:id="rId2"/><p:sldId id="300" r:id="rId7"/>"#,
        )
    });
    let batch = ops(json!([
        { "op": "pptx_duplicate_slide", "slide_index": 0 },
        { "op": "pptx_duplicate_slide", "slide_index": 2 },
    ]));
    let err = apply_patches(&b, &batch).unwrap_err();
    assert!(refused(err).contains("slide list is damaged"));
    for op in [
        json!({ "op": "pptx_delete_slide", "slide_index": 0 }),
        json!({ "op": "pptx_reorder_slides", "slide_ids": [256] }),
    ] {
        let err = apply_patches(&b, &ops(json!([op]))).unwrap_err();
        assert!(refused(err).contains("damaged"));
    }
}

#[test]
fn reorder_refuses_repeated_slide_ids() {
    let b = deck_with_presentation(|s| {
        s.replace(
            r#"<p:sldId id="256" r:id="rId2"/>"#,
            r#"<p:sldId id="256" r:id="rId2"/><p:sldId id="256" r:id="rId2"/>"#,
        )
    });
    let err = apply_patches(
        &b,
        &ops(json!([{ "op": "pptx_reorder_slides", "slide_ids": [256, 256] }])),
    )
    .unwrap_err();
    assert!(refused(err).contains("appears twice"));
}

#[test]
fn slide_and_format_ids_never_overflow() {
    let b = deck_with_presentation(|s| s.replace(r#"id="256""#, r#"id="4294967295""#));
    let err = apply_patches(
        &b,
        &ops(json!([{ "op": "pptx_duplicate_slide", "slide_index": 0 }])),
    )
    .unwrap_err();
    assert!(refused(err).contains("no free slide id"));
    let b = zip_of(&edit(parts_of(&blank_xlsx()), "xl/styles.xml", |s| {
        s.replace("<fonts", r#"<numFmts count="1"><numFmt numFmtId="4294967295" formatCode="0.0"/></numFmts><fonts"#)
    }));
    let err = apply_patches(&b, &ops(json!([{ "op": "xlsx_set_number_format", "sheet": { "index": 0 }, "range": "A1", "format_code": "0.000" }]))).unwrap_err();
    assert!(refused(err).contains("no free number format id"));
    // An existing code is still reused.
    assert!(apply_patches(&b, &ops(json!([{ "op": "xlsx_set_number_format", "sheet": { "index": 0 }, "range": "A1", "format_code": "0.0" }]))).is_ok());
}

// -- P2-7: shape operations follow the capability map --------------------------

#[test]
fn p5_charts_groups_and_frames_are_neither_moved_nor_deleted() {
    let frame = r#"<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="9" name="Chart 8"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="0"/><a:ext cx="100" cy="100"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId9"/></a:graphicData></a:graphic></p:graphicFrame><p:grpSp><p:nvGrpSpPr><p:cNvPr id="10" name="Group 9"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1" cy="1"/><a:chOff x="0" y="0"/><a:chExt cx="1" cy="1"/></a:xfrm></p:grpSpPr></p:grpSp>"#;
    let b = zip_of(&edit(pptx_parts(), "ppt/slides/slide2.xml", |s| {
        s.replace("</p:spTree>", &format!("{frame}</p:spTree>"))
    }));
    for id in [9, 10] {
        for op in [
            json!({ "op": "pptx_delete_shape", "slide_index": 1, "shape": { "id": id } }),
            json!({ "op": "pptx_set_shape_transform", "slide_index": 1, "shape": { "id": id }, "x": 5 }),
        ] {
            let err = apply_patches(&b, &ops(json!([op.clone()]))).unwrap_err();
            assert!(
                matches!(err, PatchError::Unsupported { .. }),
                "{op}: {err:?}"
            );
        }
    }
    // Plain shapes still are.
    assert!(apply_patches(
        &b,
        &ops(json!([{ "op": "pptx_delete_shape", "slide_index": 1, "shape": { "id": 4 } }]))
    )
    .is_ok());
}

#[test]
fn a_connector_holds_its_shapes() {
    let cxn = r#"<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="11" name="Connector 10"/><p:cNvCxnSpPr><a:stCxn id="3" idx="0"/><a:endCxn id="4" idx="0"/></p:cNvCxnSpPr><p:nvPr/></p:nvCxnSpPr><p:spPr/></p:cxnSp>"#;
    let b = zip_of(&edit(pptx_parts(), "ppt/slides/slide2.xml", |s| {
        s.replace("</p:spTree>", &format!("{cxn}</p:spTree>"))
    }));
    let err = apply_patches(
        &b,
        &ops(json!([{ "op": "pptx_delete_shape", "slide_index": 1, "shape": { "id": 4 } }])),
    )
    .unwrap_err();
    assert!(refused(err).contains("connector"));
}

// -- P2-8 ------------------------------------------------------------------------

#[test]
fn a_range_never_crosses_content_it_cannot_carry() {
    let b = zip_of(&edit(pptx_parts(), "ppt/slides/slide2.xml", |s| {
        s.replace(
            "<a:t>Overlapping box</a:t></a:r>",
            r#"<a:t>Over</a:t></a:r><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="a14"><a14:m xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main"/></mc:Choice></mc:AlternateContent><a:r><a:rPr lang="en-US" sz="2400" b="1"/><a:t>lapping box</a:t></a:r>"#,
        )
    }));
    let err = apply_patches(&b, &ops(json!([{ "op": "pptx_replace_text_range", "slide_index": 1, "shape": { "id": 3 }, "paragraph_index": 0, "start": 0, "end": 8, "expect_text": "Overlapp", "new_text": "X" }]))).unwrap_err();
    assert!(refused(err).contains("AlternateContent"));
    let out = apply_patches(&b, &ops(json!([{ "op": "pptx_replace_text_range", "slide_index": 1, "shape": { "id": 3 }, "paragraph_index": 0, "start": 4, "end": 8, "expect_text": "lapp", "new_text": "LAPP" }]))).unwrap();
    assert!(entry_text(&out.bytes, "ppt/slides/slide2.xml").contains("a14:m"));
}

// -- P2-9 ------------------------------------------------------------------------

#[test]
fn delete_then_duplicate_in_one_batch() {
    let before = pptx();
    let out = apply_patches(
        &before,
        &ops(json!([
            { "op": "pptx_delete_slide", "slide_index": 0 },
            { "op": "pptx_duplicate_slide", "slide_index": 0 },
        ])),
    )
    .unwrap();
    assert!(out.preservation.ok, "{:?}", out.preservation.issues);
    assert!(out
        .removed_parts
        .contains(&"ppt/slides/slide1.xml".to_string()));
    assert!(out
        .added_parts
        .contains(&"ppt/slides/slide3.xml".to_string()));
    assert_eq!(inspect_pptx(&out.bytes).unwrap().slides.len(), 2);
}

// -- P2-10 / P2-11 ---------------------------------------------------------------

#[test]
fn soft_breaks_and_coordinate_extremes() {
    let out = apply_patches(&pptx(), &ops(json!([{ "op": "pptx_replace_text_range", "slide_index": 1, "shape": { "id": 3 }, "paragraph_index": 0, "start": 4, "end": 5, "expect_text": "l", "new_text": "\u{b}" }]))).unwrap();
    assert_eq!(
        inspect_pptx(&out.bytes).unwrap().slides[1].shapes[1].text,
        "Over\u{b}apping box"
    );
    assert!(entry_text(&out.bytes, "ppt/slides/slide2.xml").contains("<a:br>"));
    for op in [
        json!({ "op": "pptx_set_shape_transform", "slide_index": 0, "shape": { "id": 4 }, "x": i64::MIN }),
        json!({ "op": "pptx_set_shape_transform", "slide_index": 0, "shape": { "id": 4 }, "y": i64::MIN }),
        json!({ "op": "pptx_add_text_box", "slide_index": 0, "x": i64::MIN, "y": 0, "cx": 1, "cy": 1, "text": "x" }),
    ] {
        let err = apply_patches(&pptx(), &ops(json!([op.clone()]))).unwrap_err();
        assert!(
            matches!(err, PatchError::InvalidPatch { .. }),
            "{op}: {err:?}"
        );
    }
}

// -- P2-12 -----------------------------------------------------------------------

#[test]
fn a_batch_cannot_grow_the_working_copy_past_the_limit() {
    let before = pptx();
    let total = audit_package(&before).unwrap().total_uncompressed;
    let limits = PackageLimits {
        max_total_uncompressed: total + 3_000,
        ..PackageLimits::default()
    };
    let dup: Vec<OfficePatch> = (0..20)
        .map(|_| {
            serde_json::from_value(json!({ "op": "pptx_duplicate_slide", "slide_index": 1 }))
                .unwrap()
        })
        .collect();
    let err = apply_patches_with_limits(&before, &dup, &limits).unwrap_err();
    assert!(
        matches!(&err, PatchError::Write(m) if m.contains("would grow past")),
        "{err:?}"
    );
    let err = apply_patches(&docx(false), &ops(json!([{ "op": "docx_set_table_cell_text", "block_index": 4, "row": 0, "col": 0, "expect_text": "Q1", "new_text": "\n".repeat(20_000) }]))).unwrap_err();
    assert!(matches!(err, PatchError::InvalidPatch { .. }), "{err:?}");
}

// -- P2-13 -----------------------------------------------------------------------

#[test]
fn styling_a_long_column_is_linear() {
    let rows: String = (1..=10_000)
        .map(|r| format!(r#"<row r="{r}"><c r="A{r}"><v>{r}</v></c></row>"#))
        .collect();
    let b = book(&rows, "");
    let t = std::time::Instant::now();
    let out = apply_patches(&b, &ops(json!([{ "op": "xlsx_set_cell_style", "sheet": { "index": 0 }, "range": "A1:B10000", "style": { "bold": true } }]))).unwrap();
    assert!(
        t.elapsed() < std::time::Duration::from_secs(20),
        "{:?}",
        t.elapsed()
    );
    let sheet = entry_text(&out.bytes, "xl/worksheets/sheet1.xml");
    assert!(sheet.contains(r#"<c r="A10000" s="1"><v>10000</v></c><c r="B10000" s="1"/>"#));
}

// -- M-RootRels: copies re-point their relationships -----------------------------

#[test]
fn a_slide_outside_the_slides_folder_copies_with_working_links() {
    let parts: Parts = pptx_parts()
        .into_iter()
        .map(|(n, d)| {
            let text = |d: Vec<u8>| String::from_utf8(d).unwrap();
            match n.as_str() {
                "ppt/slides/slide2.xml" => ("ppt/extra/slide2.xml".into(), d),
                "ppt/slides/_rels/slide2.xml.rels" => ("ppt/extra/_rels/slide2.xml.rels".into(), d),
                "ppt/_rels/presentation.xml.rels" => (
                    n,
                    text(d)
                        .replace("slides/slide2.xml", "extra/slide2.xml")
                        .into_bytes(),
                ),
                "[Content_Types].xml" => (
                    n,
                    text(d)
                        .replace("/ppt/slides/slide2.xml", "/ppt/extra/slide2.xml")
                        .into_bytes(),
                ),
                _ => (n, d),
            }
        })
        .collect();
    let b = zip_of(&parts);
    let out = apply_patches(
        &b,
        &ops(json!([{ "op": "pptx_duplicate_slide", "slide_index": 1 }])),
    )
    .unwrap();
    let rels = entry_text(&out.bytes, "ppt/extra/_rels/slide1.xml.rels");
    assert!(
        rels.contains(r#"Target="../slideLayouts/slideLayout1.xml""#),
        "{rels}"
    );
    let deck = inspect_pptx(&out.bytes).unwrap();
    assert_eq!(deck.slides.len(), 3);
    assert_eq!(deck.slides[2].title, deck.slides[1].title);
}
