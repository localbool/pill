//! Inspectors: workbook, document, deck.

mod common;

use common::*;
use pill_office::docx::BlockKind;
use pill_office::pptx::LintKind;
use pill_office::xlsx::{SheetKind, SheetState};
use pill_office::{
    inspect_docx, inspect_pptx, inspect_xlsx, read_range, CellValue, OfficeError, SheetSelector,
};

#[test]
fn workbook_summary() {
    let wb = inspect_xlsx(&xlsx()).unwrap();
    assert_eq!(wb.sheets.len(), 2);
    let sales = &wb.sheets[0];
    assert_eq!(
        (sales.sheet_id, sales.name.as_str(), sales.rel_id.as_str()),
        (1, "Sales", "rId1")
    );
    assert_eq!(sales.part_path, "xl/worksheets/sheet1.xml");
    assert_eq!(sales.kind, SheetKind::Worksheet);
    assert_eq!(sales.state, SheetState::Visible);
    assert_eq!(sales.dimension.as_deref(), Some("A1:C5"));
    assert_eq!(sales.used_range.as_deref(), Some("A1:C5"));
    assert_eq!((sales.row_count, sales.col_count), (5, 3));
    assert_eq!(sales.merged_ranges, vec!["A6:B6".to_string()]);
    assert_eq!(sales.formula_count, 4);
    assert_eq!(sales.error_cells.len(), 1);
    assert_eq!(sales.error_cells[0].address, "A5");
    assert_eq!(sales.error_cells[0].error, "#DIV/0!");
    assert_eq!(sales.error_cells[0].formula.as_deref(), Some("1/0"));

    let summary = &wb.sheets[1];
    assert_eq!((summary.sheet_id, summary.state), (4, SheetState::Hidden));
    assert_eq!(summary.formula_count, 2);

    assert_eq!(wb.total_formula_count, 6);
    assert_eq!(wb.total_error_cells, 1);
    assert!(wb.has_calc_chain);
    assert!(!wb.full_calc_on_load);
    assert_eq!(wb.defined_names.len(), 1);
    assert_eq!(wb.defined_names[0].name, "Total");
    assert_eq!(wb.defined_names[0].refers_to, "Sales!$B$4");
    assert!(!wb.defined_names[0].is_broken);
}

#[test]
fn typed_range_reader() {
    let bytes = xlsx();
    let r = read_range(&bytes, &SheetSelector::Name("sales".into()), "A1:C5", 1000).unwrap();
    assert_eq!(
        (r.sheet_id, r.sheet_name.as_str(), r.range.as_deref()),
        (1, "Sales", Some("A1:C5"))
    );
    assert_eq!(r.requested_range, "A1:C5");
    assert_eq!(r.cells.len(), 15);
    assert!(!r.truncated);
    let at = |a: &str| r.cells.iter().find(|c| c.address == a).unwrap();
    assert_eq!(at("A1").value, CellValue::Text("Region".into()));
    assert_eq!(
        at("A3").value,
        CellValue::Text("South".into()),
        "rich text joined, phonetic run left out"
    );
    assert_eq!(
        at("A4").value,
        CellValue::Text("Total".into()),
        "inline string"
    );
    assert_eq!(at("B2").value, CellValue::Number(100.0));
    assert_eq!(at("B2").style_index, Some(1));
    assert_eq!(at("B2").number_format.as_deref(), Some("0.00\" USD\""));
    assert_eq!(at("B4").formula.as_deref(), Some("SUM(B2:B3)"));
    assert_eq!(at("B4").value, CellValue::Number(350.5));
    assert_eq!(at("C2").formula.as_deref(), Some("B2*2"));
    assert_eq!(at("C3").formula, None);
    assert_eq!(at("C3").shared_formula, Some(0));
    assert_eq!(at("A5").value, CellValue::Error("#DIV/0!".into()));
    assert_eq!(at("B5").value, CellValue::Bool(true));
    assert_eq!(at("C4").value, CellValue::Empty);
    assert_eq!((at("C4").row, at("C4").col), (4, 3));

    let small = read_range(&bytes, &SheetSelector::Id(1), "A1:C5", 4).unwrap();
    assert_eq!(small.cells.len(), 4);
    assert!(small.truncated);
    assert_eq!(small.cells[3].address, "A2", "row-major");

    let by_index = read_range(&bytes, &SheetSelector::Index(1), "A1", 10).unwrap();
    assert_eq!(by_index.sheet_name, "Summary");
    assert_eq!(by_index.cells[0].formula.as_deref(), Some("Sales!B4*2"));

    assert!(matches!(
        read_range(&bytes, &SheetSelector::Name("Nope".into()), "A1", 1),
        Err(OfficeError::NotFound(_))
    ));
    assert!(matches!(
        read_range(&bytes, &SheetSelector::Id(1), "A0", 1),
        Err(OfficeError::InvalidReference(_))
    ));
}

#[test]
fn huge_ranges_are_cut_to_the_used_area() {
    let bytes = xlsx();
    let r = read_range(&bytes, &SheetSelector::Id(1), "A1:XFD1048576", 10_000_000).unwrap();
    assert_eq!(
        r.range.as_deref(),
        Some("A1:C5"),
        "cut at the last used row and column"
    );
    assert_eq!(r.requested_range, "A1:XFD1048576");
    assert_eq!(r.cells.len(), 15);
    assert!(!r.truncated);
    let past = read_range(&bytes, &SheetSelector::Id(1), "Z100:Z200", 10).unwrap();
    assert_eq!(past.range, None);
    assert!(past.cells.is_empty());
}

#[test]
fn non_finite_numbers_read_as_text() {
    let parts: Parts = xlsx_parts(&XlsxOpts::default())
        .into_iter()
        .map(|(n, d)| {
            if n == "xl/worksheets/sheet1.xml" {
                let s = String::from_utf8(d).unwrap().replace(
                    r#"<c r="B2" s="1"><v>100</v></c>"#,
                    r#"<c r="B2" s="1"><v>NaN</v></c>"#,
                );
                (n, s.into_bytes())
            } else {
                (n, d)
            }
        })
        .collect();
    let r = read_range(&zip_of(&parts), &SheetSelector::Id(1), "B2", 1).unwrap();
    assert_eq!(r.cells[0].value, CellValue::Text("NaN".into()));
}

#[test]
fn wrong_kind_is_refused() {
    assert!(matches!(
        inspect_xlsx(&docx(false)),
        Err(OfficeError::UnsupportedPackage(_))
    ));
    assert!(matches!(
        inspect_docx(&pptx()),
        Err(OfficeError::UnsupportedPackage(_))
    ));
    assert!(matches!(
        inspect_pptx(&xlsx()),
        Err(OfficeError::UnsupportedPackage(_))
    ));
}

#[test]
fn document_summary() {
    let d = inspect_docx(&docx(true)).unwrap();
    assert_eq!(d.blocks.len(), 6);
    assert_eq!(d.paragraph_count, 5);
    assert_eq!(d.blocks[1].text, "Revenue grew 12%.");
    assert_eq!(d.blocks[1].para_id.as_deref(), Some("2B3C4D5E"));
    assert_eq!(d.blocks[4].kind, BlockKind::Table);
    assert_eq!(
        d.blocks[5].text, "Old text added",
        "deleted text is left out"
    );

    assert_eq!(d.outline.len(), 2);
    assert_eq!(
        (
            d.outline[0].level,
            d.outline[0].text.as_str(),
            d.outline[0].block_index
        ),
        (1, "Quarterly Plan", 0)
    );
    assert_eq!(d.outline[0].para_id.as_deref(), Some("1A2B3C4D"));
    assert_eq!(
        (d.outline[1].level, d.outline[1].text.as_str()),
        (2, "Risks")
    );

    assert_eq!(d.tables.len(), 1);
    assert_eq!(
        (d.tables[0].block_index, d.tables[0].rows, d.tables[0].cols),
        (4, 2, 2)
    );
    assert_eq!(
        d.tables[0].preview[1],
        vec!["Q2".to_string(), "12".to_string()]
    );

    assert_eq!(d.comments.len(), 1);
    assert_eq!(d.comments[0].author.as_deref(), Some("Dana"));
    assert_eq!(d.comments[0].text, "Check supplier");

    assert_eq!(d.tracked_changes.insertions_count, 1);
    assert_eq!(d.tracked_changes.deletions_count, 1);
    assert_eq!(
        d.tracked_changes.authors,
        vec!["Alex".to_string(), "Sam".to_string()]
    );
}

#[test]
fn deck_summary() {
    let deck = inspect_pptx(&pptx()).unwrap();
    assert_eq!(
        (deck.slide_width, deck.slide_height),
        (Some(9_144_000), Some(6_858_000))
    );
    assert_eq!(deck.slides.len(), 2);
    let s0 = &deck.slides[0];
    assert_eq!(
        (s0.slide_id, s0.slide_index, s0.part_path.as_str()),
        (256, 0, "ppt/slides/slide1.xml")
    );
    assert_eq!(s0.title.as_deref(), Some("Welcome"));
    assert_eq!(s0.shape_count, 3);
    assert_eq!(s0.shapes[1].text, "Point one\nPoint two");
    assert_eq!(s0.shapes[1].placeholder.as_deref(), Some("body"));
    assert_eq!(s0.shapes[1].shape_id, Some(3));
    let b = s0.shapes[2].bounds.unwrap();
    assert_eq!(
        (b.x, b.y, b.cx, b.cy),
        (6_000_000, 4_000_000, 1_000_000, 1_000_000)
    );
    assert_eq!(s0.notes.as_deref(), Some("Say hello"));

    let s1 = &deck.slides[1];
    assert_eq!(
        (s1.slide_id, s1.title.as_deref(), s1.notes.as_deref()),
        (257, Some("Numbers"), None)
    );
    let kinds: Vec<(LintKind, Vec<usize>)> = deck
        .warnings
        .iter()
        .filter(|w| w.slide_index == 1)
        .map(|w| (w.kind, w.shape_indexes.clone()))
        .collect();
    assert!(
        kinds.contains(&(LintKind::OutOfBounds, vec![2])),
        "{kinds:?}"
    );
    assert!(
        kinds.contains(&(LintKind::Overlap, vec![0, 1])),
        "{kinds:?}"
    );
    assert!(
        deck.warnings.iter().all(|w| w.slide_index == 1),
        "slide 0 is clean: {:?}",
        deck.warnings
    );
}

// -- placeholder bounds inherited from the layout and master ---------------

mod inherited_bounds {
    use super::*;
    use pill_office::blank_pptx;
    use pill_office::pptx::{Bounds, DeckSummary};
    use std::io::{Cursor, Read};

    const SLIDE: &str = "ppt/slides/slide1.xml";
    const SLIDE_RELS: &str = "ppt/slides/_rels/slide1.xml.rels";
    const LAYOUT1: &str = "ppt/slideLayouts/slideLayout1.xml";
    const LAYOUT2: &str = "ppt/slideLayouts/slideLayout2.xml";
    const LAYOUT2_RELS: &str = "ppt/slideLayouts/_rels/slideLayout2.xml.rels";
    const MASTER: &str = "ppt/slideMasters/slideMaster1.xml";
    const P_NS: &str = "http://schemas.openxmlformats.org/presentationml/2006/main";

    // blank_pptx(): Title Slide layout, then the master's title and body.
    const CTR_TITLE: (i64, i64, i64, i64) = (1_524_000, 1_122_363, 9_144_000, 2_387_600);
    const SUBTITLE: (i64, i64, i64, i64) = (1_524_000, 3_602_038, 9_144_000, 1_655_762);
    const M_TITLE: (i64, i64, i64, i64) = (838_200, 365_125, 10_515_600, 1_325_563);
    const M_BODY: (i64, i64, i64, i64) = (838_200, 1_825_625, 10_515_600, 4_351_338);

    fn unzip(bytes: &[u8]) -> Parts {
        let mut a = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        (0..a.len())
            .map(|i| {
                let mut f = a.by_index(i).unwrap();
                let mut v = Vec::new();
                f.read_to_end(&mut v).unwrap();
                (f.name().unwrap().into_owned(), v)
            })
            .collect()
    }

    fn blank_parts() -> Parts {
        unzip(&blank_pptx())
    }

    fn deck(parts: &Parts) -> DeckSummary {
        inspect_pptx(&zip_of(parts)).unwrap()
    }

    fn b(t: (i64, i64, i64, i64)) -> Option<Bounds> {
        Some(Bounds {
            x: t.0,
            y: t.1,
            cx: t.2,
            cy: t.3,
        })
    }

    /// Slide 1's shape bounds, in order.
    fn bounds(d: &DeckSummary) -> Vec<Option<Bounds>> {
        d.slides[0].shapes.iter().map(|s| s.bounds).collect()
    }

    /// A placeholder shape (`ph`: the `p:ph` attributes) with or without a
    /// transform of its own.
    fn ph_shape(id: u32, ph: &str, xfrm: Option<(i64, i64, i64, i64)>) -> String {
        let sp_pr = match xfrm {
            Some(t) => format!("<p:spPr>{}</p:spPr>", whole_xfrm(t)),
            None => "<p:spPr/>".into(),
        };
        ph_shape_with(id, &format!("<p:ph {ph}/>"), &sp_pr)
    }

    /// A placeholder shape with its `p:ph` element and `p:spPr` as given.
    fn ph_shape_with(id: u32, ph: &str, sp_pr: &str) -> String {
        format!(
            "<p:sp><p:nvSpPr><p:cNvPr id=\"{id}\" name=\"Shape {id}\"/><p:cNvSpPr/><p:nvPr>{ph}</p:nvPr></p:nvSpPr>{sp_pr}<p:txBody><a:bodyPr/><a:p><a:endParaRPr lang=\"en-US\"/></a:p></p:txBody></p:sp>"
        )
    }

    fn whole_xfrm((x, y, cx, cy): (i64, i64, i64, i64)) -> String {
        format!("<a:xfrm><a:off x=\"{x}\" y=\"{y}\"/><a:ext cx=\"{cx}\" cy=\"{cy}\"/></a:xfrm>")
    }

    /// Slide 1's first placeholder (the centred title) with `sp_pr` as its
    /// shape properties.
    fn title_sp_pr(parts: Parts, sp_pr: &str) -> Parts {
        edit(parts, SLIDE, |s| s.replacen("<p:spPr/>", sp_pr, 1))
    }

    /// Title and Content with boxes of its own: its title, then its
    /// content placeholder (`idx="1"`, no type).
    const L2_TITLE: (i64, i64, i64, i64) = (100, 200, 300, 400);
    const L2_BODY: (i64, i64, i64, i64) = (500, 600, 700, 800);
    fn layout2_with_boxes(parts: Parts) -> Parts {
        edit(parts, LAYOUT2, |s| {
            s.replacen(
                "<p:spPr/>",
                &format!("<p:spPr>{}</p:spPr>", whole_xfrm(L2_TITLE)),
                1,
            )
            .replacen(
                "<p:spPr/>",
                &format!("<p:spPr>{}</p:spPr>", whole_xfrm(L2_BODY)),
                1,
            )
        })
    }

    /// Slide 1's placeholders replaced by `shapes`.
    fn slide_shapes(parts: Parts, shapes: &[String]) -> Parts {
        edit(parts, SLIDE, |s| {
            let start = s.find("<p:sp>").unwrap();
            let end = s.find("</p:spTree>").unwrap();
            format!("{}{}{}", &s[..start], shapes.concat(), &s[end..])
        })
    }

    fn add_shape(parts: Parts, name: &str, shape: &str) -> Parts {
        edit(parts, name, |s| {
            s.replacen("</p:spTree>", &format!("{shape}</p:spTree>"), 1)
        })
    }

    fn on_layout2(parts: Parts) -> Parts {
        edit(parts, SLIDE_RELS, |s| {
            s.replace("slideLayout1.xml", "slideLayout2.xml")
        })
    }

    #[test]
    fn blank_title_slide_takes_its_layout_bounds() {
        let d = inspect_pptx(&blank_pptx()).unwrap();
        let s = &d.slides[0];
        assert_eq!(s.shapes[0].placeholder.as_deref(), Some("ctrTitle"));
        assert_eq!(s.shapes[1].placeholder.as_deref(), Some("subTitle"));
        assert_eq!(bounds(&d), vec![b(CTR_TITLE), b(SUBTITLE)]);
        assert!(d.warnings.is_empty(), "{:?}", d.warnings);
    }

    #[test]
    fn layout_without_transforms_falls_through_to_the_master() {
        // Title and Content: its title and `idx="1"` placeholders carry no
        // transform, so the slide's take the master's.
        let parts = on_layout2(blank_parts());
        let parts = edit(parts, SLIDE, |s| {
            s.replace("type=\"ctrTitle\"", "type=\"title\"")
                .replace("type=\"subTitle\" idx=\"1\"", "idx=\"1\"")
        });
        let d = deck(&parts);
        assert_eq!(d.slides[0].shapes[1].placeholder.as_deref(), Some("body"));
        assert_eq!(bounds(&d), vec![b(M_TITLE), b(M_BODY)]);
    }

    #[test]
    fn master_type_fallback() {
        // Through a layout placeholder without bounds: ctrTitle has no
        // layout match and becomes the master's title; subTitle idx 1
        // matches the layout's idx 1 and becomes the master's body.
        let d = deck(&on_layout2(blank_parts()));
        assert_eq!(bounds(&d), vec![b(M_TITLE), b(M_BODY)]);

        // With no matching layout placeholder at all: obj is the master's
        // body.
        let parts = edit(blank_parts(), SLIDE, |s| {
            s.replace("type=\"subTitle\" idx=\"1\"", "type=\"obj\"")
        });
        assert_eq!(bounds(&deck(&parts)), vec![b(CTR_TITLE), b(M_BODY)]);

        // A master index shared with a placeholder of another kind (a date
        // at idx 7) is not this one: a picture at idx 7 is the body.
        let parts = add_shape(
            blank_parts(),
            MASTER,
            &ph_shape(9, "type=\"dt\" idx=\"7\"", Some((1, 2, 3, 4))),
        );
        let parts = add_shape(
            on_layout2(parts),
            SLIDE,
            &ph_shape(4, "type=\"pic\" idx=\"7\"", None),
        );
        assert_eq!(bounds(&deck(&parts))[2], b(M_BODY));
        // While the date itself, by type, is the master's date.
        let parts = add_shape(
            blank_parts(),
            MASTER,
            &ph_shape(9, "type=\"dt\" idx=\"7\"", Some((1, 2, 3, 4))),
        );
        let parts = add_shape(parts, SLIDE, &ph_shape(4, "type=\"dt\" idx=\"12\"", None));
        assert_eq!(bounds(&deck(&parts))[2], b((1, 2, 3, 4)));
    }

    #[test]
    fn layout_index_wins_over_type() {
        // A slide body at idx 1 on the Title Slide layout is placed by the
        // layout's idx 1 (its subtitle), not by type.
        let parts = edit(blank_parts(), SLIDE, |s| {
            s.replace("type=\"subTitle\" idx=\"1\"", "type=\"body\" idx=\"1\"")
        });
        assert_eq!(bounds(&deck(&parts)), vec![b(CTR_TITLE), b(SUBTITLE)]);
    }

    #[test]
    fn a_transform_of_its_own_wins() {
        let parts = edit(blank_parts(), SLIDE, |s| {
            s.replacen(
                "<p:spPr/>",
                "<p:spPr><a:xfrm><a:off x=\"10\" y=\"20\"/><a:ext cx=\"30\" cy=\"40\"/></a:xfrm></p:spPr>",
                1,
            )
        });
        assert_eq!(
            bounds(&deck(&parts)),
            vec![b((10, 20, 30, 40)), b(SUBTITLE)]
        );
    }

    #[test]
    fn a_shape_that_is_not_a_placeholder_inherits_nothing() {
        let shape = "<p:sp><p:nvSpPr><p:cNvPr id=\"9\" name=\"Box\"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:p><a:r><a:t>Loose</a:t></a:r></a:p></p:txBody></p:sp>";
        let d = deck(&add_shape(blank_parts(), SLIDE, shape));
        assert_eq!(d.slides[0].shapes[2].placeholder, None);
        assert_eq!(bounds(&d), vec![b(CTR_TITLE), b(SUBTITLE), None]);
    }

    #[test]
    fn missing_or_unreadable_layouts_and_masters_leave_no_bounds() {
        let empty_rels = |_: &str| {
            "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"/>".to_string()
        };
        let cases: Vec<(&str, Parts)> = vec![
            (
                "no layout relationship",
                edit(blank_parts(), SLIDE_RELS, empty_rels),
            ),
            (
                "layout part missing",
                edit(blank_parts(), SLIDE_RELS, |s| {
                    s.replace("slideLayout1.xml", "slideLayout9.xml")
                }),
            ),
            (
                "external layout",
                edit(blank_parts(), SLIDE_RELS, |s| {
                    s.replace(
                        "Target=\"../slideLayouts/slideLayout1.xml\"",
                        "Target=\"https://example.invalid/layout.xml\" TargetMode=\"External\"",
                    )
                }),
            ),
            (
                "master part missing",
                edit(on_layout2(blank_parts()), LAYOUT2_RELS, |s| {
                    s.replace("slideMaster1.xml", "slideMaster9.xml")
                }),
            ),
            (
                "no master relationship",
                edit(on_layout2(blank_parts()), LAYOUT2_RELS, empty_rels),
            ),
        ];
        for (what, parts) in cases {
            let d = deck(&parts);
            assert_eq!(d.slides.len(), 1, "{what}");
            assert_eq!(d.slides[0].shapes.len(), 2, "{what}");
            assert_eq!(bounds(&d), vec![None, None], "{what}");
        }

        // A layout with no shape tree has nothing to match: its master
        // still places the slide's placeholders.
        let parts = edit(blank_parts(), LAYOUT1, |_| {
            format!("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><p:sldLayout xmlns:p=\"{P_NS}\"><p:cSld/></p:sldLayout>")
        });
        assert_eq!(bounds(&deck(&parts)), vec![b(M_TITLE), b(M_BODY)]);
    }

    #[test]
    fn a_partial_transform_is_merged_piece_by_piece() {
        // An offset alone (python-pptx setting `left`/`top`): its own
        // place, the layout's size.
        let off_only = "<p:spPr><a:xfrm><a:off x=\"10\" y=\"20\"/></a:xfrm></p:spPr>";
        let d = deck(&title_sp_pr(blank_parts(), off_only));
        assert_eq!(
            bounds(&d),
            vec![b((10, 20, CTR_TITLE.2, CTR_TITLE.3)), b(SUBTITLE)]
        );
        // An extent alone: the layout's place, its own size.
        let ext_only = "<p:spPr><a:xfrm><a:ext cx=\"30\" cy=\"40\"/></a:xfrm></p:spPr>";
        let d = deck(&title_sp_pr(blank_parts(), ext_only));
        assert_eq!(bounds(&d)[0], b((CTR_TITLE.0, CTR_TITLE.1, 30, 40)));
        // An empty transform, or an offset missing a value, is the layout's.
        for sp_pr in [
            "<p:spPr><a:xfrm/></p:spPr>",
            "<p:spPr><a:xfrm rot=\"0\"></a:xfrm></p:spPr>",
            "<p:spPr><a:xfrm><a:off x=\"10\"/></a:xfrm></p:spPr>",
        ] {
            let d = deck(&title_sp_pr(blank_parts(), sp_pr));
            assert_eq!(bounds(&d)[0], b(CTR_TITLE), "{sp_pr}");
        }

        // Through a layout without boxes, the rest comes from the master.
        let parts = edit(on_layout2(blank_parts()), SLIDE, |s| {
            s.replace("type=\"ctrTitle\"", "type=\"title\"")
        });
        let d = deck(&title_sp_pr(parts, off_only));
        assert_eq!(bounds(&d)[0], b((10, 20, M_TITLE.2, M_TITLE.3)));

        // A layout's own partial transform: the slide's offset, else the
        // layout's, over the master's extent.
        let parts = edit(on_layout2(blank_parts()), LAYOUT2, |s| {
            s.replacen(
                "<p:spPr/>",
                "<p:spPr><a:xfrm><a:off x=\"7\" y=\"8\"/></a:xfrm></p:spPr>",
                1,
            )
        });
        let parts = edit(parts, SLIDE, |s| {
            s.replace("type=\"ctrTitle\"", "type=\"title\"")
        });
        assert_eq!(bounds(&deck(&parts))[0], b((7, 8, M_TITLE.2, M_TITLE.3)));
        let ext_only = "<p:spPr><a:xfrm><a:ext cx=\"30\" cy=\"40\"/></a:xfrm></p:spPr>";
        assert_eq!(
            bounds(&deck(&title_sp_pr(parts, ext_only)))[0],
            b((7, 8, 30, 40))
        );
    }

    #[test]
    fn a_partial_transform_with_no_layout_match_takes_the_rest_from_the_master() {
        // `obj` has no placeholder on Title Slide: its own offset (or
        // extent) over the master's body.
        let obj = |sp_pr: &str| {
            let parts = edit(blank_parts(), SLIDE, |s| {
                s.replace("type=\"subTitle\" idx=\"1\"", "type=\"obj\"")
            });
            // The subtitle's (now `obj`'s) `p:spPr` is the slide's second.
            edit(parts, SLIDE, |s| {
                let first = s.find("<p:spPr/>").unwrap() + "<p:spPr/>".len();
                let at = first + s[first..].find("<p:spPr/>").unwrap();
                format!("{}{sp_pr}{}", &s[..at], &s[at + "<p:spPr/>".len()..])
            })
        };
        let off_only = "<p:spPr><a:xfrm><a:off x=\"10\" y=\"20\"/></a:xfrm></p:spPr>";
        assert_eq!(
            bounds(&deck(&obj(off_only))),
            vec![b(CTR_TITLE), b((10, 20, M_BODY.2, M_BODY.3))]
        );
        let ext_only = "<p:spPr><a:xfrm><a:ext cx=\"30\" cy=\"40\"/></a:xfrm></p:spPr>";
        assert_eq!(
            bounds(&deck(&obj(ext_only)))[1],
            b((M_BODY.0, M_BODY.1, 30, 40))
        );
        // With no master either, a partial transform is no box.
        let parts = edit(
            obj(off_only),
            "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
            |s| s.replace("slideMaster1.xml", "slideMaster9.xml"),
        );
        assert_eq!(bounds(&deck(&parts)), vec![b(CTR_TITLE), None]);
    }

    #[test]
    fn the_master_placeholder_is_the_layouts_not_the_slides() {
        // A date at idx 1 on Title and Content takes the layout's idx 1,
        // whose type is left out: the master's body, not a date.
        let parts = add_shape(
            on_layout2(blank_parts()),
            SLIDE,
            &ph_shape(4, "type=\"dt\" idx=\"1\"", None),
        );
        let parts = edit(parts, SLIDE, |s| {
            s.replace("type=\"subTitle\" idx=\"1\"", "type=\"title\"")
        });
        assert_eq!(bounds(&deck(&parts))[2], b(M_BODY));
    }

    #[test]
    fn layout_types_match_their_equivalents() {
        // On Title and Content with boxes of its own: a centred title is
        // its title; `obj`, a bare `p:ph` and an explicit `body` (with no
        // index) are its content placeholder, whose type is left out.
        let parts = slide_shapes(
            layout2_with_boxes(on_layout2(blank_parts())),
            &[
                ph_shape(2, "type=\"ctrTitle\"", None),
                ph_shape(3, "type=\"obj\"", None),
                ph_shape_with(4, "<p:ph/>", "<p:spPr/>"),
                ph_shape(5, "type=\"body\"", None),
            ],
        );
        let d = deck(&parts);
        assert_eq!(
            d.slides[0]
                .shapes
                .iter()
                .map(|s| s.placeholder.as_deref())
                .collect::<Vec<_>>(),
            vec![Some("ctrTitle"), Some("obj"), Some("body"), Some("body")]
        );
        assert_eq!(
            bounds(&d),
            vec![b(L2_TITLE), b(L2_BODY), b(L2_BODY), b(L2_BODY)]
        );

        // An exact match wins over an equivalent one: a layout with both a
        // title and a centred title places each slide title by its own.
        let parts = add_shape(
            layout2_with_boxes(on_layout2(blank_parts())),
            LAYOUT2,
            &ph_shape(9, "type=\"ctrTitle\"", Some((1, 2, 3, 4))),
        );
        let parts = slide_shapes(
            parts,
            &[
                ph_shape(2, "type=\"title\"", None),
                ph_shape(3, "type=\"ctrTitle\"", None),
            ],
        );
        assert_eq!(bounds(&deck(&parts)), vec![b(L2_TITLE), b((1, 2, 3, 4))]);
    }

    #[test]
    fn placeholder_index_spellings() {
        // An index with spaces around it is that index: the layout's
        // subtitle.
        let parts = edit(blank_parts(), SLIDE, |s| {
            s.replace("type=\"subTitle\" idx=\"1\"", "type=\"body\" idx=\" 1 \"")
        });
        assert_eq!(bounds(&deck(&parts))[1], b(SUBTITLE));
        // One that is not a number is no index: a body matched by type has
        // nothing on Title Slide, so it is the master's body.
        for idx in ["x", "", "-1", "1.0"] {
            let parts = edit(blank_parts(), SLIDE, |s| {
                s.replace(
                    "type=\"subTitle\" idx=\"1\"",
                    &format!("type=\"body\" idx=\"{idx}\""),
                )
            });
            assert_eq!(bounds(&deck(&parts))[1], b(M_BODY), "idx={idx:?}");
        }
        // A bare `p:ph` on Title Slide (no content placeholder there) is
        // the master's body too.
        let parts = slide_shapes(blank_parts(), &[ph_shape_with(2, "<p:ph/>", "<p:spPr/>")]);
        assert_eq!(bounds(&deck(&parts)), vec![b(M_BODY)]);
    }

    #[test]
    fn a_picture_placeholder_inherits_too() {
        let pic = |ph: &str| {
            format!("<p:pic><p:nvPicPr><p:cNvPr id=\"4\" name=\"Picture 3\"/><p:cNvPicPr/><p:nvPr><p:ph {ph}/></p:nvPr></p:nvPicPr><p:blipFill/><p:spPr/></p:pic>")
        };
        // By index on Title Slide: the subtitle's box.
        let d = deck(&add_shape(
            blank_parts(),
            SLIDE,
            &pic("type=\"pic\" idx=\"1\""),
        ));
        let s = &d.slides[0].shapes[2];
        assert_eq!(s.kind, pill_office::pptx::ShapeKind::Picture);
        assert_eq!(s.placeholder.as_deref(), Some("pic"));
        assert_eq!(s.bounds, b(SUBTITLE));
        // With no index and no layout match: the master's body.
        let d = deck(&add_shape(blank_parts(), SLIDE, &pic("type=\"pic\"")));
        assert_eq!(bounds(&d)[2], b(M_BODY));
    }

    #[test]
    fn slides_on_different_layouts_each_take_their_own() {
        // Three slides, the same placeholders, on Title Slide, Title and
        // Content, then Title Slide again: each is placed by its own
        // layout (the tables are cached per layout part, not per deck).
        let mut parts = blank_parts();
        let slide = parts.iter().find(|(n, _)| n == SLIDE).unwrap().1.clone();
        let rels = parts
            .iter()
            .find(|(n, _)| n == SLIDE_RELS)
            .unwrap()
            .1
            .clone();
        let rels = String::from_utf8(rels).unwrap();
        for (n, layout) in [(2, "slideLayout2.xml"), (3, "slideLayout1.xml")] {
            parts.push((format!("ppt/slides/slide{n}.xml"), slide.clone()));
            parts.push((
                format!("ppt/slides/_rels/slide{n}.xml.rels"),
                rels.replace("slideLayout1.xml", layout).into_bytes(),
            ));
        }
        let parts = edit(parts, "ppt/presentation.xml", |s| {
            s.replace(
                "<p:sldId id=\"256\" r:id=\"rId2\"/>",
                "<p:sldId id=\"256\" r:id=\"rId2\"/><p:sldId id=\"257\" r:id=\"rId20\"/><p:sldId id=\"258\" r:id=\"rId21\"/>",
            )
        });
        let parts = edit(parts, "ppt/_rels/presentation.xml.rels", |s| {
            s.replace(
                "</Relationships>",
                "<Relationship Id=\"rId20\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide\" Target=\"slides/slide2.xml\"/><Relationship Id=\"rId21\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide\" Target=\"slides/slide3.xml\"/></Relationships>",
            )
        });
        let parts = edit(parts, "[Content_Types].xml", |s| {
            s.replace(
                "</Types>",
                "<Override PartName=\"/ppt/slides/slide2.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.presentationml.slide+xml\"/><Override PartName=\"/ppt/slides/slide3.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.presentationml.slide+xml\"/></Types>",
            )
        });
        let d = deck(&parts);
        let all: Vec<Vec<Option<Bounds>>> = d
            .slides
            .iter()
            .map(|s| s.shapes.iter().map(|x| x.bounds).collect())
            .collect();
        assert_eq!(
            all,
            vec![
                vec![b(CTR_TITLE), b(SUBTITLE)],
                vec![b(M_TITLE), b(M_BODY)],
                vec![b(CTR_TITLE), b(SUBTITLE)],
            ]
        );
    }

    // -- the draw copy (`render_copy`) ------------------------------------

    /// The draw copy, which must inspect exactly as the original does.
    fn draw_copy(parts: &Parts) -> Option<Vec<u8>> {
        let bytes = zip_of(parts);
        let copy = pill_office::render_copy(&bytes).unwrap()?;
        let all = |d: &DeckSummary| -> Vec<Vec<Option<Bounds>>> {
            d.slides
                .iter()
                .map(|s| s.shapes.iter().map(|x| x.bounds).collect())
                .collect()
        };
        assert_eq!(
            all(&inspect_pptx(&copy).unwrap()),
            all(&inspect_pptx(&bytes).unwrap())
        );
        Some(copy)
    }

    /// Slide 1's `p:sp` elements in a deck, in order.
    fn slide_sps(bytes: &[u8]) -> Vec<String> {
        entry_text(bytes, SLIDE)
            .split("<p:sp>")
            .skip(1)
            .map(|s| s[..s.find("</p:sp>").unwrap()].to_string())
            .collect()
    }

    #[test]
    fn a_deck_every_renderer_places_alike_needs_no_draw_copy() {
        // Placed wholly by same-type layout placeholders, an empty
        // transform, no shape properties at all, a whole box of its own.
        assert_eq!(pill_office::render_copy(&blank_pptx()).unwrap(), None);
        for sp_pr in [
            "<p:spPr><a:xfrm/></p:spPr>",
            "",
            &format!("<p:spPr>{}</p:spPr>", whole_xfrm((1, 2, 3, 4))),
        ] {
            assert_eq!(
                draw_copy(&title_sp_pr(blank_parts(), sp_pr)),
                None,
                "{sp_pr}"
            );
        }
        // Not a presentation: drawn as it is.
        assert_eq!(pill_office::render_copy(&xlsx()).unwrap(), None);
        assert_eq!(pill_office::render_copy(&docx(false)).unwrap(), None);
    }

    #[test]
    fn a_partial_transform_is_drawn_from_a_whole_box() {
        let off_only = "<p:spPr><a:xfrm><a:off x=\"10\" y=\"20\"/></a:xfrm></p:spPr>";
        let parts = title_sp_pr(blank_parts(), off_only);
        let copy = draw_copy(&parts).expect("a draw copy");
        let (before, after) = (slide_sps(&zip_of(&parts)), slide_sps(&copy));
        assert!(
            after[0].contains(&format!(
                "<a:xfrm><a:off x=\"10\" y=\"20\"/><a:ext cx=\"{}\" cy=\"{}\"/></a:xfrm>",
                CTR_TITLE.2, CTR_TITLE.3
            )),
            "{}",
            after[0]
        );
        // The subtitle, placed by its layout's own, is left as it is.
        assert_eq!(after[1], before[1]);

        // An extent alone takes the layout's place; the rotation stays.
        let ext_only = "<p:spPr><a:xfrm rot=\"60000\" flipH=\"1\"><a:ext cx=\"30\" cy=\"40\"/></a:xfrm></p:spPr>";
        let copy = draw_copy(&title_sp_pr(blank_parts(), ext_only)).expect("a draw copy");
        let sp = &slide_sps(&copy)[0];
        assert!(
            sp.contains(&format!(
                "<a:off x=\"{}\" y=\"{}\"/><a:ext cx=\"30\" cy=\"40\"/>",
                CTR_TITLE.0, CTR_TITLE.1
            )),
            "{sp}"
        );
        assert!(
            sp.contains("rot=\"60000\"") && sp.contains("flipH=\"1\""),
            "{sp}"
        );
    }

    #[test]
    fn a_centred_title_on_a_title_layout_is_drawn_from_a_whole_box() {
        // Title and Content with boxes of its own has no ctrTitle: the
        // slide's takes the layout's title (the engine would take the
        // master's). Its content placeholder (idx 1, no type) is not the
        // subtitle's type either: both are boxed.
        let parts = layout2_with_boxes(on_layout2(blank_parts()));
        let copy = draw_copy(&parts).expect("a draw copy");
        let sps = slide_sps(&copy);
        assert!(sps[0].contains(&whole_xfrm(L2_TITLE)), "{}", sps[0]);
        assert!(sps[1].contains(&whole_xfrm(L2_BODY)), "{}", sps[1]);
        // With the types the layout's own, nothing is boxed.
        let parts = edit(parts, SLIDE, |s| {
            s.replace("type=\"ctrTitle\"", "type=\"title\"")
                .replace("type=\"subTitle\" idx=\"1\"", "idx=\"1\"")
        });
        assert_eq!(draw_copy(&parts), None);
    }

    #[test]
    fn a_box_put_together_from_layout_and_master_is_drawn_whole() {
        // The layout's title has an offset alone: the box is its offset
        // over the master's extent.
        let parts = edit(on_layout2(blank_parts()), LAYOUT2, |s| {
            s.replacen(
                "<p:spPr/>",
                "<p:spPr><a:xfrm><a:off x=\"7\" y=\"8\"/></a:xfrm></p:spPr>",
                1,
            )
        });
        let parts = edit(parts, SLIDE, |s| {
            s.replace("type=\"ctrTitle\"", "type=\"title\"")
        });
        let copy = draw_copy(&parts).expect("a draw copy");
        assert!(slide_sps(&copy)[0].contains(&whole_xfrm((7, 8, M_TITLE.2, M_TITLE.3))));
        // A partial transform with nothing to complete it is left as it is.
        let off_only = "<p:spPr><a:xfrm><a:off x=\"10\" y=\"20\"/></a:xfrm></p:spPr>";
        let parts = edit(
            title_sp_pr(blank_parts(), off_only),
            "ppt/slides/_rels/slide1.xml.rels",
            |s| s.replace("slideLayout1.xml", "slideLayout9.xml"),
        );
        assert_eq!(pill_office::render_copy(&zip_of(&parts)).unwrap(), None);
    }

    #[test]
    fn an_inherited_filled_title_is_linted() {
        // The title, placed by its layout and filled in, under a text box
        // laid over it: they overlap. The subtitle, filled in too, sits
        // below the title and overlaps nothing.
        let parts = edit(blank_parts(), SLIDE, |s| {
            s.replacen(
                "<a:p><a:endParaRPr lang=\"en-US\"/></a:p>",
                "<a:p><a:r><a:rPr lang=\"en-US\"/><a:t>Launch plan</a:t></a:r></a:p>",
                2,
            )
        });
        let d = deck(&parts);
        assert_eq!(d.slides[0].title.as_deref(), Some("Launch plan"));
        assert!(d.warnings.is_empty(), "{:?}", d.warnings);

        let over = format!(
            "<p:sp><p:nvSpPr><p:cNvPr id=\"9\" name=\"Note\"/><p:cNvSpPr txBox=\"1\"/><p:nvPr/></p:nvSpPr><p:spPr>{}</p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>Over the title</a:t></a:r></a:p></p:txBody></p:sp>",
            whole_xfrm((CTR_TITLE.0 + 1_000, CTR_TITLE.1 + 1_000, 2_000_000, 500_000))
        );
        let d = deck(&add_shape(parts, SLIDE, &over));
        assert_eq!(d.warnings.len(), 1, "{:?}", d.warnings);
        assert_eq!(d.warnings[0].kind, LintKind::Overlap);
        assert_eq!(d.warnings[0].shape_indexes, vec![0, 2]);
    }
}
