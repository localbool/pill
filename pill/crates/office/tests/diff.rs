//! Semantic diff across workbooks, documents and decks.

mod common;

use common::*;
use pill_office::{
    apply_patches, diff_packages, diff_packages_with_limit, CellValue, OfficeChange, OfficeKind,
    OfficePatch, SheetSelector,
};

fn set(sheet: u32, cell: &str, value: Option<CellValue>, formula: Option<&str>) -> OfficePatch {
    OfficePatch::XlsxSetCell {
        sheet: SheetSelector::Id(sheet),
        cell: cell.into(),
        value,
        formula: formula.map(str::to_string),
        expect: None,
    }
}

#[test]
fn identical_packages_have_no_changes() {
    let b = xlsx();
    let d = diff_packages(&b, &b).unwrap();
    assert_eq!(d.kind, OfficeKind::Xlsx);
    assert!(d.changes.is_empty());
    assert_eq!(d.summary, "No changes");
}

#[test]
fn workbook_cells_formulas_and_sheets() {
    let before = xlsx();
    let after = apply_patches(
        &before,
        &[
            set(1, "B2", Some(CellValue::Number(125.0)), None),
            set(1, "B6", None, Some("B4*2")),
            set(4, "A9", Some(CellValue::Text("hi".into())), None),
            OfficePatch::XlsxRenameSheet {
                sheet: SheetSelector::Id(4),
                new_name: "Overview".into(),
            },
        ],
    )
    .unwrap()
    .bytes;
    let d = diff_packages(&before, &after).unwrap();
    assert!(d.changes.contains(&OfficeChange::CellChanged {
        sheet_id: 1,
        sheet_name: "Sales".into(),
        cell: "B2".into(),
        before_value: CellValue::Number(100.0),
        after_value: CellValue::Number(125.0),
        before_formula: None,
        after_formula: None,
    }));
    assert!(d.changes.iter().any(|c| matches!(c, OfficeChange::CellChanged { cell, after_formula: Some(f), .. } if cell == "B6" && f == "B4*2")));
    assert!(d.changes.contains(&OfficeChange::SheetRenamed {
        sheet_id: 4,
        before: "Summary".into(),
        after: "Overview".into()
    }));
    assert_eq!(d.stats.cells_changed, 3);
    assert_eq!(d.stats.formulas_changed, 1);
    assert_eq!(d.stats.sheets_touched, 2);
    assert_eq!(
        d.summary,
        "3 cells changed across 2 sheets, 1 formula updated, 1 sheet renamed"
    );
    assert!(d.parts.modified.contains(&"xl/workbook.xml".to_string()));
    assert!(!d.truncated);

    let json = serde_json::to_value(&d).unwrap();
    assert_eq!(json["changes"][0]["type"], "sheet_renamed");
}

#[test]
fn sheets_added_and_removed_by_id() {
    let before = plain_xlsx();
    let parts: Parts = xlsx_parts(&XlsxOpts {
        chart: false,
        ..XlsxOpts::default()
    })
    .into_iter()
    .map(|(n, d)| {
        if n == "xl/workbook.xml" {
            (
                n,
                String::from_utf8(d)
                    .unwrap()
                    .replace(r#"sheetId="4""#, r#"sheetId="7""#)
                    .into_bytes(),
            )
        } else {
            (n, d)
        }
    })
    .collect();
    let d = diff_packages(&before, &zip_of(&parts)).unwrap();
    assert!(d.changes.contains(&OfficeChange::SheetRemoved {
        sheet_id: 4,
        name: "Summary".into()
    }));
    assert!(d.changes.contains(&OfficeChange::SheetAdded {
        sheet_id: 7,
        name: "Summary".into()
    }));
    assert_eq!(d.summary, "1 sheet added, 1 sheet removed");
}

#[test]
fn bounded_with_exact_totals() {
    let before = plain_xlsx();
    let patches: Vec<OfficePatch> = (1..=20)
        .map(|r| {
            set(
                1,
                &format!("F{r}"),
                Some(CellValue::Number(f64::from(r))),
                None,
            )
        })
        .collect();
    let after = apply_patches(&before, &patches).unwrap().bytes;
    let d = diff_packages_with_limit(&before, &after, 5).unwrap();
    assert_eq!(d.changes.len(), 5);
    assert_eq!(d.total_changes, 20);
    assert!(d.truncated);
    assert_eq!(d.stats.cells_changed, 20);
    assert!(d.summary.starts_with("20 cells changed across 1 sheet"));
}

#[test]
fn document_paragraphs_and_comments() {
    let before = docx(false);
    let after = apply_patches(
        &before,
        &[OfficePatch::DocxReplaceParagraph {
            block_index: 1,
            para_id: None,
            expect_text: "Revenue grew 12%.".into(),
            new_text: "Revenue grew 15%.".into(),
            track_changes: false,
            author: None,
            date: None,
        }],
    )
    .unwrap()
    .bytes;
    let d = diff_packages(&before, &after).unwrap();
    assert_eq!(
        d.changes,
        vec![OfficeChange::ParagraphChanged {
            block_index: 1,
            para_id: Some("2B3C4D5E".into()),
            before: "Revenue grew 12%.".into(),
            after: "Revenue grew 15%.".into()
        }]
    );
    assert_eq!(d.summary, "1 paragraph changed");

    // An inserted paragraph aligns as an insertion, not a cascade of edits.
    let parts: Parts = docx_parts(false)
        .into_iter()
        .map(|(n, d)| {
            if n == "word/document.xml" {
                let s = String::from_utf8(d).unwrap().replace(
                    r#"<w:p w14:paraId="3C4D5E6F">"#,
                    r#"<w:p w14:paraId="0F0F0F0F"><w:r><w:t>Inserted</w:t></w:r></w:p><w:p w14:paraId="3C4D5E6F">"#,
                );
                (n, s.into_bytes())
            } else if n == "word/comments.xml" {
                let s = String::from_utf8(d).unwrap().replace(
                    "</w:comments>",
                    r#"<w:comment w:id="2" w:author="Lee"><w:p><w:r><w:t>Agreed</w:t></w:r></w:p></w:comment></w:comments>"#,
                );
                (n, s.into_bytes())
            } else {
                (n, d)
            }
        })
        .collect();
    let d = diff_packages(&before, &zip_of(&parts)).unwrap();
    assert!(
        d.changes.contains(&OfficeChange::ParagraphAdded {
            block_index: 2,
            para_id: Some("0F0F0F0F".into()),
            text: "Inserted".into()
        }),
        "{:?}",
        d.changes
    );
    assert!(d.changes.contains(&OfficeChange::CommentAdded {
        id: "2".into(),
        author: Some("Lee".into()),
        text: "Agreed".into()
    }));
    assert_eq!(d.stats.paragraphs_changed, 0);
    assert_eq!(d.summary, "1 paragraph added, 1 comment added");
}

#[test]
fn tracked_changes_delta() {
    let d = diff_packages(&docx(false), &docx(true)).unwrap();
    assert!(d.changes.iter().any(|c| matches!(
        c,
        OfficeChange::TrackedChangesDelta {
            insertions_before: 0,
            insertions_after: 1,
            deletions_before: 0,
            deletions_after: 1
        }
    )));
    assert!(d
        .changes
        .iter()
        .any(|c| matches!(c, OfficeChange::ParagraphChanged { block_index: 5, .. })));
}

#[test]
fn deck_text_notes_and_slides() {
    let before = pptx();
    let after = apply_patches(
        &before,
        &[
            OfficePatch::PptxReplaceText {
                slide_index: 1,
                shape_index: 0,
                expect_text: "Numbers".into(),
                new_text: "The numbers".into(),
            },
            OfficePatch::PptxSetSpeakerNotes {
                slide_index: 1,
                expect_text: None,
                new_text: "Pause here".into(),
            },
        ],
    )
    .unwrap()
    .bytes;
    let d = diff_packages(&before, &after).unwrap();
    assert!(d.changes.contains(&OfficeChange::SlideTextChanged {
        slide_id: 257,
        slide_index: 1,
        shape_index: 0,
        shape_name: Some("Title 1".into()),
        before: "Numbers".into(),
        after: "The numbers".into(),
    }));
    assert!(d.changes.contains(&OfficeChange::SpeakerNotesChanged {
        slide_id: 257,
        slide_index: 1,
        before: None,
        after: Some("Pause here".into())
    }));
    assert_eq!(d.summary, "1 slide changed, 1 speaker note updated");
    assert!(d
        .parts
        .added
        .contains(&"ppt/notesSlides/notesSlide2.xml".to_string()));

    // Reordered and removed slides.
    let swapped: Parts = pptx_parts()
        .into_iter()
        .map(|(n, d)| {
            if n == "ppt/presentation.xml" {
                let s = String::from_utf8(d).unwrap().replace(
                    r#"<p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/>"#,
                    r#"<p:sldId id="257" r:id="rId3"/><p:sldId id="256" r:id="rId2"/>"#,
                );
                (n, s.into_bytes())
            } else {
                (n, d)
            }
        })
        .collect();
    let d = diff_packages(&before, &zip_of(&swapped)).unwrap();
    assert!(
        d.changes.contains(&OfficeChange::SlideMoved {
            slide_id: 256,
            before_index: 0,
            after_index: 1
        }),
        "{:?}",
        d.changes
    );
    let dropped: Parts = pptx_parts()
        .into_iter()
        .map(|(n, d)| {
            if n == "ppt/presentation.xml" {
                (
                    n,
                    String::from_utf8(d)
                        .unwrap()
                        .replace(r#"<p:sldId id="257" r:id="rId3"/>"#, "")
                        .into_bytes(),
                )
            } else {
                (n, d)
            }
        })
        .collect();
    let d = diff_packages(&before, &zip_of(&dropped)).unwrap();
    assert_eq!(
        d.changes,
        vec![OfficeChange::SlideRemoved {
            slide_id: 257,
            slide_index: 1,
            title: Some("Numbers".into())
        }]
    );
    assert_eq!(d.summary, "1 slide removed");
}

#[test]
fn kinds_must_match() {
    assert!(diff_packages(&xlsx(), &docx(false)).is_err());
}
