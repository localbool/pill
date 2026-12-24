//! The engine API: blank templates, the capability map, inspection with
//! target hashes, batches and typed refusals, hostile input.

mod common;

use common::*;
use pill_office::{
    apply_operations, audit_package, blank_docx, blank_pptx, blank_xlsx, create_blank,
    inspect_capabilities, inspect_document, inspect_docx, inspect_pptx, inspect_xlsx,
    CapabilityLevel, OfficeKind, OperationBatch, RecommendedTier, RefusalCode,
};
use serde_json::json;

fn batch(v: serde_json::Value) -> OperationBatch {
    OperationBatch::from_json(&v.to_string()).unwrap()
}

fn feature<'a>(map: &'a pill_office::CapabilityMap, name: &str) -> &'a pill_office::Capability {
    map.features
        .iter()
        .find(|f| f.feature == name)
        .unwrap_or_else(|| panic!("no feature {name}: {:?}", map.features))
}

#[test]
fn blanks_are_deterministic_valid_and_editable() {
    for (bytes, kind) in [
        (blank_xlsx(), OfficeKind::Xlsx),
        (blank_docx(), OfficeKind::Docx),
        (blank_pptx(), OfficeKind::Pptx),
    ] {
        assert_eq!(
            create_blank(kind).unwrap(),
            bytes,
            "{kind:?} is not deterministic"
        );
        let audit = audit_package(&bytes).unwrap();
        assert_eq!(audit.kind, kind);
        assert_eq!(audit.recommended_tier, RecommendedTier::InstantSafe);
        assert!(
            audit.complex_features.is_empty(),
            "{:?}",
            audit.complex_features
        );
        let caps = inspect_capabilities(&bytes).unwrap();
        assert_eq!(caps.level, CapabilityLevel::Editable);
        assert!(!caps.operations.is_empty());
        let inspection = inspect_document(&bytes).unwrap();
        assert_eq!(inspection.kind, kind);
    }
    assert_eq!(
        inspect_xlsx(&blank_xlsx()).unwrap().sheets[0].name,
        "Sheet1"
    );
    assert_eq!(inspect_docx(&blank_docx()).unwrap().blocks.len(), 1);
    let deck = inspect_pptx(&blank_pptx()).unwrap();
    assert_eq!(deck.slides.len(), 1);
    assert_eq!(deck.slide_width, Some(12_192_000));
    assert!(deck.warnings.is_empty(), "{:?}", deck.warnings);
}

#[test]
fn blank_round_trips_through_edit_inspect_and_diff() {
    let xlsx = blank_xlsx();
    let out = apply_operations(
        &xlsx,
        &batch(json!({ "base_hash": inspect_document(&xlsx).unwrap().base_hash, "ops": [
            { "op": "xlsx_set_cell_value", "sheet": { "index": 0 }, "cell": "A1", "value": { "type": "text", "value": "الإيرادات" } },
            { "op": "xlsx_set_cell_value", "sheet": { "index": 0 }, "cell": "B1", "value": { "type": "number", "value": 1250.5 } },
            { "op": "xlsx_set_cell_formula", "sheet": { "index": 0 }, "cell": "B2", "formula": "B1*2" },
            { "op": "xlsx_set_cell_style", "sheet": { "index": 0 }, "range": "A1:B1", "style": { "bold": true, "number_format": "#,##0.00" } },
            { "op": "xlsx_add_sheet", "name": "Notes" },
            { "op": "xlsx_insert_rows", "sheet": { "index": 0 }, "row": 1, "count": 1 },
        ] })),
    )
    .unwrap();
    assert!(out.recalc_on_load);
    assert!(!out.changes.changes.is_empty());
    let wb = inspect_xlsx(&out.bytes).unwrap();
    assert_eq!(wb.sheets.len(), 2);
    let read = pill_office::read_range(
        &out.bytes,
        &pill_office::SheetSelector::Index(0),
        "A2:B3",
        10,
    )
    .unwrap();
    let values: Vec<_> = read
        .cells
        .iter()
        .map(|c| (c.address.clone(), c.value.clone(), c.formula.clone()))
        .collect();
    assert!(
        values.contains(&(
            "A2".into(),
            pill_office::CellValue::Text("الإيرادات".into()),
            None
        )),
        "{values:?}"
    );
    assert!(
        values.contains(&(
            "B3".into(),
            pill_office::CellValue::Empty,
            Some("B2*2".into())
        )),
        "{values:?}"
    );

    let docx = blank_docx();
    let out = apply_operations(
        &docx,
        &batch(json!([
            { "op": "docx_insert_paragraph_after", "text": "التقرير السنوي", "style_id": "Title" },
            { "op": "docx_replace_text_range", "block_index": 1, "start": 0, "end": 0, "expect_text": "", "new_text": "First line" },
            { "op": "docx_set_run_format", "block_index": 1, "format": { "bold": true } },
        ])),
    )
    .unwrap();
    let summary = inspect_docx(&out.bytes).unwrap();
    assert_eq!(summary.blocks[0].text, "التقرير السنوي");
    assert_eq!(summary.blocks[1].text, "First line");

    let pptx = blank_pptx();
    let out = apply_operations(
        &pptx,
        &batch(json!([
            { "op": "pptx_replace_shape_text", "slide_index": 0, "shape": { "index": 0 }, "expect_text": "", "new_text": "عنوان العرض" },
            { "op": "pptx_duplicate_slide", "slide_index": 0 },
            { "op": "pptx_add_text_box", "slide_index": 1, "x": 914400, "y": 914400, "cx": 4000000, "cy": 800000, "text": "Second" },
            { "op": "pptx_set_shape_transform", "slide_index": 0, "shape": { "index": 1 }, "x": 1524000, "y": 4000000, "cx": 9144000, "cy": 1000000 },
        ])),
    )
    .unwrap();
    let deck = inspect_pptx(&out.bytes).unwrap();
    assert_eq!(deck.slides.len(), 2);
    assert_eq!(deck.slides[0].title.as_deref(), Some("عنوان العرض"));
    assert_eq!(deck.slides[1].shapes.last().unwrap().text, "Second");
    assert_eq!(deck.slides[0].shapes[1].bounds.unwrap().y, 4_000_000);
}

#[test]
fn capability_maps_classify_features() {
    let caps = inspect_capabilities(&xlsx()).unwrap();
    assert_eq!(caps.kind, OfficeKind::Xlsx);
    assert_eq!(feature(&caps, "cells").level, CapabilityLevel::Editable);
    assert_eq!(feature(&caps, "cells").count, 2);
    assert_eq!(feature(&caps, "charts").level, CapabilityLevel::PreviewOnly);
    assert!(feature(&caps, "charts").reason.is_some());
    assert_eq!(
        feature(&caps, "custom_xml").level,
        CapabilityLevel::PreviewOnly
    );
    assert!(caps.operations.contains(&"xlsx_insert_rows".to_string()));

    let macro_book = zip_of(&xlsx_parts(&XlsxOpts {
        main_type: SHEET_MACRO,
        extra: vec![("xl/vbaProject.bin".into(), b"\xd0\xcf\x11\xe0fake".to_vec())],
        ..XlsxOpts::default()
    }));
    let caps = inspect_capabilities(&macro_book).unwrap();
    let macros = feature(&caps, "macros");
    assert_eq!(macros.level, CapabilityLevel::Unsupported);
    assert!(macros.reason.as_deref().unwrap().contains("never runs"));
    assert_eq!(macros.parts, ["xl/vbaProject.bin"]);

    let caps = inspect_capabilities(&docx(true)).unwrap();
    assert_eq!(
        feature(&caps, "paragraphs").level,
        CapabilityLevel::Editable
    );
    assert_eq!(feature(&caps, "tables").level, CapabilityLevel::Editable);
    assert_eq!(
        feature(&caps, "tracked_changes").level,
        CapabilityLevel::PreviewOnly
    );
    assert_eq!(
        feature(&caps, "comments").level,
        CapabilityLevel::PreviewOnly
    );

    let caps = inspect_capabilities(&pptx()).unwrap();
    assert_eq!(feature(&caps, "slides").count, 2);
    assert_eq!(feature(&caps, "text_shapes").count, 5);
    assert_eq!(feature(&caps, "pictures").level, CapabilityLevel::Editable);
    assert_eq!(feature(&caps, "speaker_notes").targets, ["slide:0"]);
    assert_eq!(
        feature(&caps, "masters_and_layouts").level,
        CapabilityLevel::PreviewOnly
    );
    let json = serde_json::to_value(&caps).unwrap();
    assert_eq!(json["level"], "editable");
    assert_eq!(json["features"][0]["level"], "editable");
}

#[test]
fn encrypted_and_foreign_packages_are_described_not_opened() {
    let mut cfb = vec![0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
    cfb.extend(std::iter::repeat_n(0u8, 512));
    cfb.extend("EncryptedPackage".encode_utf16().flat_map(u16::to_le_bytes));
    cfb.extend(std::iter::repeat_n(0u8, 512));
    let caps = inspect_capabilities(&cfb).unwrap();
    assert_eq!(caps.level, CapabilityLevel::Unsupported);
    assert!(caps.operations.is_empty());
    assert!(caps.reason.unwrap().contains("password"));
    let err = apply_operations(
        &cfb,
        &batch(json!([{ "op": "docx_insert_paragraph_after", "text": "x" }])),
    )
    .unwrap_err();
    assert_eq!(err.code, RefusalCode::Protected);
}

#[test]
fn hostile_packages_are_refused_before_any_edit() {
    let edit_op = batch(json!([{ "op": "docx_insert_paragraph_after", "text": "x" }]));
    // An external entity (XXE).
    let parts = edit(docx_parts(false), "word/document.xml", |s| {
        s.replacen(
            "<w:document",
            "<!DOCTYPE w:document [<!ENTITY xxe SYSTEM \"file:///etc/passwd\">]><w:document",
            1,
        )
    });
    let err = apply_operations(&zip_of(&parts), &edit_op).unwrap_err();
    assert_eq!(err.code, RefusalCode::Unreadable, "{err:?}");
    assert!(inspect_document(&zip_of(&parts)).is_err());
    // A path that climbs out of the package.
    let mut parts = docx_parts(false);
    parts.push(part("zz/evil.xml", "<x/>"));
    let forged = forge(zip_of(&parts), b"zz/evil.xml", b"../evil.xml");
    let err = apply_operations(&forged, &edit_op).unwrap_err();
    assert_eq!(err.code, RefusalCode::Unreadable, "{err:?}");
    // A compression bomb.
    let mut parts = docx_parts(false);
    parts.push(("word/media/bomb.bin".into(), vec![0u8; 8 * 1024 * 1024]));
    let err = apply_operations(&zip_of(&parts), &edit_op).unwrap_err();
    assert_eq!(err.code, RefusalCode::Unreadable, "{err:?}");
    // Not a package at all.
    assert_eq!(
        apply_operations(b"PK\x03\x04 nope", &edit_op)
            .unwrap_err()
            .code,
        RefusalCode::Unreadable
    );
}

#[test]
fn untouched_entries_are_byte_identical_by_sha256() {
    let before = pptx();
    let out = apply_operations(
        &before,
        &batch(json!([{ "op": "pptx_replace_text_range", "slide_index": 1, "shape": { "index": 1 }, "paragraph_index": 0, "start": 0, "end": 11, "expect_text": "Overlapping", "new_text": "متداخل" }])),
    )
    .unwrap();
    let a = audit_package(&before).unwrap().entry_hashes;
    let b = audit_package(&out.bytes).unwrap().entry_hashes;
    let changed: Vec<&String> = a.keys().filter(|k| a.get(*k) != b.get(*k)).collect();
    assert_eq!(changed, ["ppt/slides/slide2.xml"]);
    assert_eq!(out.untouched_verified, a.len() - 1);
    assert_eq!(out.modified_parts, ["ppt/slides/slide2.xml"]);
}

#[test]
fn inspection_hashes_drive_preconditions() {
    let before = docx(false);
    let inspection = inspect_document(&before).unwrap();
    assert!(inspection.document.is_some());
    assert_eq!(inspection.targets.blocks.len(), 6);
    let table = &inspection.targets.blocks[4];
    assert_eq!(table.cells.len(), 2);
    let para = &inspection.targets.blocks[2];
    let out = apply_operations(
        &before,
        &batch(json!({ "base_hash": inspection.base_hash, "ops": [
            { "op": "docx_delete_paragraph", "block_index": 2, "expected_hash": para.hash },
        ] })),
    )
    .unwrap();
    assert_eq!(out.base_hash, inspection.base_hash);
    // The same batch again: the document changed.
    let err = apply_operations(
        &out.bytes,
        &batch(json!({ "base_hash": inspection.base_hash, "ops": [
            { "op": "docx_delete_paragraph", "block_index": 2, "expected_hash": para.hash },
        ] })),
    )
    .unwrap_err();
    assert_eq!(err.code, RefusalCode::StaleHash);
    assert_eq!(err.op_index, None);
    // Empty and oversized batches.
    assert_eq!(
        apply_operations(&before, &batch(json!([])))
            .unwrap_err()
            .code,
        RefusalCode::Invalid
    );
    let pptx_inspection = inspect_document(&pptx()).unwrap();
    assert_eq!(pptx_inspection.targets.slides[0].shapes.len(), 3);
    assert_eq!(
        pptx_inspection.targets.slides[0].shapes[2].shape_id,
        Some(4)
    );
    let xlsx_inspection = inspect_document(&xlsx()).unwrap();
    assert_eq!(xlsx_inspection.targets.sheets.len(), 2);
}

// -- accelerated read-only inspection ---------------------------------------

use pill_office::{
    audit_package_with_limits, inspect_accelerated, inspect_document_with_limits,
    read_range_with_limits, OfficeError, PackageLimits, SheetSelector,
};

fn encrypted_cfb() -> Vec<u8> {
    let mut cfb = vec![0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
    cfb.extend(std::iter::repeat_n(0u8, 512));
    cfb.extend("EncryptedPackage".encode_utf16().flat_map(u16::to_le_bytes));
    cfb.extend(std::iter::repeat_n(0u8, 512));
    cfb
}

#[test]
fn accelerated_inspection_matches_inspect_document_in_one_pass() {
    for (bytes, kind) in [
        (xlsx(), OfficeKind::Xlsx),
        (plain_xlsx(), OfficeKind::Xlsx),
        (docx(false), OfficeKind::Docx),
        (docx(true), OfficeKind::Docx),
        (pptx(), OfficeKind::Pptx),
    ] {
        let full = inspect_document(&bytes).unwrap();
        for limits in [PackageLimits::default(), PackageLimits::large_file()] {
            let fast = inspect_accelerated(&bytes, &limits).unwrap();
            assert_eq!(fast.kind, kind);
            assert_eq!(fast.base_hash, full.base_hash);
            assert_eq!(fast.audit, full.audit);
            assert_eq!(fast.workbook, full.workbook, "{kind:?}");
            assert_eq!(fast.document, full.document, "{kind:?}");
            assert_eq!(fast.deck, full.deck, "{kind:?}");
            assert_eq!(fast.recalc.is_some(), kind == OfficeKind::Xlsx);
            assert!(!fast.large_file_mode && fast.summary_unavailable.is_none());
            // It round-trips as JSON (the hub caches it so).
            let json = serde_json::to_string(&fast).unwrap();
            assert_eq!(
                serde_json::from_str::<pill_office::AcceleratedInspection>(&json).unwrap(),
                fast
            );
        }
        assert_eq!(
            inspect_document_with_limits(&bytes, &PackageLimits::large_file()).unwrap(),
            full
        );
    }
    // Encrypted: described, not refused, nothing read.
    let cfb = encrypted_cfb();
    let fast = inspect_accelerated(&cfb, &PackageLimits::large_file()).unwrap();
    assert!(fast.audit.is_encrypted && fast.audit.is_protected());
    assert!(
        fast.workbook.is_none()
            && fast.document.is_none()
            && fast.deck.is_none()
            && fast.recalc.is_none()
    );
    assert_eq!(fast.audit, inspect_document(&cfb).unwrap().audit);
}

#[test]
fn recalc_metadata_of_a_plain_workbook() {
    let recalc = inspect_accelerated(&xlsx(), &PackageLimits::default())
        .unwrap()
        .recalc
        .unwrap();
    assert_eq!(recalc.calc_id.as_deref(), Some("191029"));
    assert_eq!(recalc.calc_mode, None);
    assert!(recalc.has_calc_chain && !recalc.full_calc_on_load);
    assert_eq!(recalc.total_formulas, 6);
    assert_eq!(
        (recalc.shared_formula_groups, recalc.shared_formula_cells),
        (1, 2)
    );
    assert_eq!(
        (
            recalc.uncached_formulas,
            recalc.volatile_formulas,
            recalc.array_formulas
        ),
        (0, 0, 0)
    );
    assert_eq!(
        (recalc.cross_sheet_formulas, recalc.external_ref_formulas),
        (2, 0)
    );
    assert_eq!(recalc.error_cells, 1);
    assert!(
        !recalc.needs_recalc && recalc.recalc_reasons.is_empty(),
        "{:?}",
        recalc.recalc_reasons
    );
    assert_eq!(recalc.sheets.len(), 2);
    assert_eq!(
        (
            recalc.sheets[0].name.as_str(),
            recalc.sheets[0].total_formulas
        ),
        ("Sales", 4)
    );
    assert_eq!(
        (
            recalc.sheets[1].name.as_str(),
            recalc.sheets[1].cross_sheet_formulas
        ),
        ("Summary", 2)
    );
}

const RECALC_SHEET: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><f>NOW()</f></c><c r="B1" t="str"><f>"NOW()"&amp;"TODAY()"</f><v>NOW()TODAY()</v></c><c r="C1"><f t="shared" ref="C1:C3" si="0">TODAY()+A1</f><v>1</v></c></row><row r="2"><c r="C2"><f t="shared" si="0"/><v>2</v></c><c r="D2"><f t="array" ref="D2:D3">A1:A2*2</f><v>3</v></c></row><row r="3"><c r="C3"><f t="shared" si="0"/><v>3</v></c><c r="E3"><f>[1]Rates!A1</f><v>4</v></c><c r="F3"><f>Summary!A1</f><v>5</v></c><c r="G3" t="e"><v>#N/A</v></c><c r="H3"><f>rand_total(1)</f><v>6</v></c></row></sheetData></worksheet>"#;

#[test]
fn recalc_metadata_counts_volatile_uncached_shared_array_and_external_formulas() {
    let parts = edit(
        xlsx_parts(&XlsxOpts {
            chart: false,
            ..XlsxOpts::default()
        }),
        "xl/worksheets/sheet1.xml",
        |_| RECALC_SHEET.to_string(),
    );
    let parts = edit(parts, "xl/workbook.xml", |s| {
        s.replace(
            r#"<calcPr calcId="191029"/>"#,
            r#"<calcPr calcId="191029" calcMode="manual" fullCalcOnLoad="1"/>"#,
        )
    });
    let parts = edit(parts, "xl/_rels/workbook.xml.rels", |s| {
        s.replace(r#"<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/calcChain" Target="calcChain.xml"/>"#, "")
    });
    let bytes = zip_of(&parts);
    let fast = inspect_accelerated(&bytes, &PackageLimits::large_file()).unwrap();
    let recalc = fast.recalc.unwrap();
    let sales = &recalc.sheets[0];
    assert_eq!(sales.total_formulas, 9, "{sales:?}");
    assert_eq!(sales.uncached_formulas, 1, "A1 has no cached value");
    assert_eq!(
        sales.volatile_formulas, 4,
        "NOW in A1, TODAY in C1 and the two cells sharing it; never in a string: {sales:?}"
    );
    assert_eq!(sales.array_formulas, 1);
    assert_eq!(
        (sales.shared_formula_groups, sales.shared_formula_cells),
        (1, 3)
    );
    assert_eq!(
        (sales.cross_sheet_formulas, sales.external_ref_formulas),
        (1, 1)
    );
    assert_eq!(sales.error_cells, 1);
    assert_eq!(recalc.calc_mode.as_deref(), Some("manual"));
    assert!(recalc.full_calc_on_load && !recalc.has_calc_chain);
    assert_eq!(recalc.total_formulas, 11);
    assert_eq!(recalc.cross_sheet_formulas, 3);
    assert!(recalc.needs_recalc && !recalc.incomplete);
    assert_eq!(
        recalc.recalc_reasons,
        [
            "full_calc_on_load",
            "uncached_formulas",
            "volatile_formulas",
            "missing_calc_chain"
        ]
    );
    // The summary is inspect_xlsx's own.
    assert_eq!(fast.workbook.unwrap(), inspect_xlsx(&bytes).unwrap());
}

/// A workbook whose one sheet holds `rows` rows of ten numbers: over 2
/// million XML nodes from about 48,000 rows.
fn wide_workbook(rows: usize) -> Vec<u8> {
    let mut sheet = String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>"#,
    );
    for r in 1..=rows {
        sheet.push_str(&format!(r#"<row r="{r}">"#));
        for (c, col) in ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"]
            .iter()
            .enumerate()
        {
            sheet.push_str(&format!(
                r#"<c r="{col}{r}"><v>{}</v></c>"#,
                (r * 7919 + c * 104_729) % 1_000_003
            ));
        }
        sheet.push_str("</row>");
    }
    sheet.push_str("</sheetData></worksheet>");
    let parts = edit(
        xlsx_parts(&XlsxOpts {
            chart: false,
            ..XlsxOpts::default()
        }),
        "xl/worksheets/sheet1.xml",
        |_| sheet.clone(),
    );
    zip_of(&parts)
}

#[test]
fn large_file_limits_read_a_workbook_past_the_default_node_bound() {
    let bytes = wide_workbook(56_000);
    // Under the default limits: audited, but its sheet cannot be read.
    assert!(matches!(
        inspect_xlsx(&bytes),
        Err(OfficeError::XmlTooLarge { .. })
    ));
    assert!(matches!(
        inspect_document(&bytes),
        Err(OfficeError::XmlTooLarge { .. })
    ));
    assert!(matches!(
        pill_office::read_range(&bytes, &SheetSelector::Index(0), "A1", 1),
        Err(OfficeError::XmlTooLarge { .. })
    ));
    let degraded = inspect_accelerated(&bytes, &PackageLimits::default()).unwrap();
    assert!(degraded.large_file_mode && degraded.workbook.is_none());
    assert!(
        degraded
            .summary_unavailable
            .as_deref()
            .is_some_and(|why| why.contains("nodes")),
        "{:?}",
        degraded.summary_unavailable
    );
    let recalc = degraded.recalc.unwrap();
    assert!(recalc.incomplete && recalc.sheets[0].oversized && !recalc.sheets[1].oversized);
    // Under the large-file limits: read whole, its sheet said to be past
    // what the default limits (the patcher's) read, and never instant-safe.
    let fast = inspect_accelerated(&bytes, &PackageLimits::large_file()).unwrap();
    assert!(fast.large_file_mode && fast.summary_unavailable.is_none());
    assert_eq!(fast.audit.oversized_xml_parts, ["xl/worksheets/sheet1.xml"]);
    assert_eq!(
        fast.audit.recommended_tier,
        RecommendedTier::CollaboraPreferred
    );
    assert_eq!(
        audit_package(&plain_xlsx()).unwrap().recommended_tier,
        RecommendedTier::InstantSafe,
        "the same workbook, small"
    );
    assert_eq!(
        degraded.audit.oversized_xml_parts,
        ["xl/worksheets/sheet1.xml"],
        "listed once"
    );
    let book = fast.workbook.unwrap();
    assert_eq!(book.sheets[0].cell_count, 560_000);
    assert_eq!(book.sheets[0].used_range.as_deref(), Some("A1:J56000"));
    assert!(!fast.recalc.unwrap().incomplete);
    let read = read_range_with_limits(
        &bytes,
        &SheetSelector::Index(0),
        "A56000:B56000",
        10,
        &PackageLimits::large_file(),
    )
    .unwrap();
    assert_eq!(read.cells.len(), 2);
    assert_eq!(
        read.cells[0].value,
        pill_office::CellValue::Number(((56_000 * 7919) % 1_000_003) as f64)
    );
}

#[test]
fn large_file_limits_still_refuse_bombs_entities_and_deep_nesting() {
    let large = PackageLimits::large_file();
    assert_eq!(
        (large.max_entries, large.max_xml_nodes),
        (16_384, 8_000_000)
    );
    assert_eq!(
        (large.max_total_uncompressed, large.max_entry_uncompressed),
        (512 << 20, 128 << 20)
    );
    let d = PackageLimits::default();
    assert_eq!(
        (
            large.max_compression_ratio,
            large.ratio_threshold_bytes,
            large.max_xml_depth,
            large.max_xml_attributes
        ),
        (
            d.max_compression_ratio,
            d.ratio_threshold_bytes,
            d.max_xml_depth,
            d.max_xml_attributes
        )
    );

    let mut bomb = xlsx_parts(&XlsxOpts::default());
    bomb.push(("xl/bomb.bin".into(), vec![0u8; 10 * 1024 * 1024]));
    let bomb = zip_of(&bomb);
    assert!(matches!(
        inspect_accelerated(&bomb, &large),
        Err(OfficeError::CompressionRatio { .. })
    ));
    assert!(matches!(
        audit_package_with_limits(&bomb, &large),
        Err(OfficeError::CompressionRatio { .. })
    ));

    let xxe = r#"<?xml version="1.0"?><!DOCTYPE d [<!ENTITY x SYSTEM "file:///etc/passwd">]><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>&x;</w:t></w:r></w:p></w:body></w:document>"#;
    let parts = edit(docx_parts(false), "word/document.xml", |_| xxe.to_string());
    assert!(matches!(
        inspect_accelerated(&zip_of(&parts), &large),
        Err(OfficeError::XmlDtd(_))
    ));

    let mut deep = xlsx_parts(&XlsxOpts::default());
    deep.push(part(
        "customXml/deep.xml",
        &format!("{}{}", "<a>".repeat(200), "</a>".repeat(200)),
    ));
    assert!(matches!(
        inspect_accelerated(&zip_of(&deep), &large),
        Err(OfficeError::XmlTooDeep { .. })
    ));
}

#[test]
fn an_oversized_shared_strings_part_leaves_the_summary_and_recalc_out_never_the_inspection() {
    let sst: String = (0..2_000)
        .map(|i| format!("<si><t>s{i}</t></si>"))
        .collect();
    let parts = edit(
        xlsx_parts(&XlsxOpts {
            chart: false,
            ..XlsxOpts::default()
        }),
        "xl/sharedStrings.xml",
        |_| {
            format!(
                r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">{sst}</sst>"#
            )
        },
    );
    let bytes = zip_of(&parts);
    let tight = PackageLimits {
        max_xml_nodes: 1_000,
        ..PackageLimits::default()
    };
    let fast = inspect_accelerated(&bytes, &tight).unwrap();
    assert!(
        fast.audit
            .oversized_xml_parts
            .iter()
            .any(|p| p == "xl/sharedStrings.xml"),
        "{:?}",
        fast.audit.oversized_xml_parts
    );
    assert!(
        fast.workbook.is_none() && fast.recalc.is_none(),
        "neither is read"
    );
    assert!(
        fast.summary_unavailable
            .as_deref()
            .is_some_and(|why| why.contains("sharedStrings")),
        "{:?}",
        fast.summary_unavailable
    );
    // Within the limits, both read.
    let whole = inspect_accelerated(&bytes, &PackageLimits::large_file()).unwrap();
    assert!(whole.workbook.is_some() && whole.recalc.is_some());
}

#[test]
fn a_cached_shared_string_result_is_cached_and_ref_errors_count_once_per_cell() {
    let sheet = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><f>"Region"</f><v>0</v></c><c r="B1"><f>#REF!+1</f><v>1</v></c><c r="C1" t="e"><f>#REF!*2</f><v>#REF!</v></c><c r="D1"><f t="shared" ref="D1:D3" si="3">#REF!-1</f><v>0</v></c></row><row r="2"><c r="D2"><f t="shared" si="3"/><v>0</v></c></row><row r="3"><c r="D3" t="e"><f t="shared" si="3"/><v>#REF!</v></c><c r="E3" t="e"><v>#N/A</v></c><c r="F3"><f>IF(ISNA(E3),#N/A,1)</f><v>1</v></c></row></sheetData></worksheet>"#;
    let parts = edit(
        xlsx_parts(&XlsxOpts {
            chart: false,
            ..XlsxOpts::default()
        }),
        "xl/worksheets/sheet1.xml",
        |_| sheet.to_string(),
    );
    let recalc = inspect_accelerated(&zip_of(&parts), &PackageLimits::default())
        .unwrap()
        .recalc
        .unwrap();
    let sales = &recalc.sheets[0];
    assert_eq!(sales.total_formulas, 7, "{sales:?}");
    assert_eq!(
        sales.uncached_formulas, 0,
        "a shared string's index is a cached value: {sales:?}"
    );
    // B1, C1, D1, D2 and D3 (one each), E3 by its value; F3's #N/A is no
    // #REF!.
    assert_eq!(sales.error_cells, 6, "{sales:?}");
    assert_eq!(
        (sales.cross_sheet_formulas, sales.external_ref_formulas),
        (0, 0),
        "`#REF!` is no sheet: {sales:?}"
    );
}
