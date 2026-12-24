//! What Pill Office can do with each part of a package: edit it surgically,
//! show it unchanged, or only keep it.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::package::{ComplexFeature, OfficeKind, OfficePackage};
use crate::{docx, pptx, xlsx, OfficeError};

/// How far Pill Office can go with a feature.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CapabilityLevel {
    /// Safe for surgical edits.
    Editable,
    /// Shown and kept byte for byte; editing is blocked.
    PreviewOnly,
    /// Kept untouched, never interpreted (and never executed).
    Unsupported,
}

/// One feature of a package and what can be done with it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Capability {
    /// `cells`, `paragraphs`, `charts`, `macros`, … (snake case).
    pub feature: String,
    pub level: CapabilityLevel,
    /// How many there are.
    pub count: usize,
    /// Why it is not editable, in plain words.
    #[serde(default)]
    pub reason: Option<String>,
    /// The parts that hold it (at most [`MAX_LISTED`]).
    #[serde(default)]
    pub parts: Vec<String>,
    /// Where it is (`sheet:Sales`, `block:3`, `slide:0/shape:4`; at most
    /// [`MAX_LISTED`]).
    #[serde(default)]
    pub targets: Vec<String>,
}

/// What Pill Office can do with a package, for editors and agents alike.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CapabilityMap {
    pub kind: OfficeKind,
    /// The whole document's level: `editable` when any surgical operation
    /// applies.
    pub level: CapabilityLevel,
    #[serde(default)]
    pub reason: Option<String>,
    /// The operations (`op` names) that may be applied to it.
    pub operations: Vec<String>,
    pub features: Vec<Capability>,
}

/// Most parts and targets listed per feature.
pub const MAX_LISTED: usize = 50;

const XLSX_OPS: [&str; 20] = [
    "xlsx_set_cell",
    "xlsx_clear_cell",
    "xlsx_rename_sheet",
    "xlsx_set_cell_value",
    "xlsx_set_cell_formula",
    "xlsx_set_cell_style",
    "xlsx_set_number_format",
    "xlsx_add_sheet",
    "xlsx_insert_rows",
    "xlsx_delete_rows",
    "xlsx_insert_cols",
    "xlsx_delete_cols",
    "xlsx_set_formula_caches",
    "xlsx_merge_cells",
    "xlsx_unmerge_cells",
    "xlsx_set_col_width",
    "xlsx_set_row_height",
    "xlsx_set_freeze_panes",
    "xlsx_delete_sheet",
    "expect_hash",
];
const DOCX_OPS: [&str; 21] = [
    "docx_replace_paragraph",
    "docx_replace_paragraph_text",
    "docx_replace_text_range",
    "docx_set_run_format",
    "docx_set_paragraph_style",
    "docx_insert_paragraph_after",
    "docx_delete_paragraph",
    "docx_set_table_cell_text",
    "docx_insert_table",
    "docx_insert_table_row",
    "docx_delete_table_row",
    "docx_insert_table_col",
    "docx_delete_table_col",
    "docx_insert_horizontal_rule",
    "docx_replace_table_cell_text_range",
    "docx_set_hyperlink",
    "docx_remove_hyperlink",
    "docx_insert_image",
    "docx_update_image",
    "docx_delete_image",
    "expect_hash",
];
const PPTX_OPS: [&str; 18] = [
    "pptx_replace_text",
    "pptx_set_speaker_notes",
    "pptx_replace_shape_text",
    "pptx_replace_text_range",
    "pptx_set_shape_transform",
    "pptx_set_shape_style",
    "pptx_add_text_box",
    "pptx_insert_image",
    "pptx_delete_shape",
    "pptx_duplicate_slide",
    "pptx_add_slide",
    "pptx_delete_slide",
    "pptx_reorder_slides",
    "pptx_add_shape",
    "pptx_reorder_shape",
    "pptx_duplicate_shape",
    "pptx_set_slide_background",
    "expect_hash",
];

#[derive(Default)]
struct Collect {
    features: BTreeMap<String, Capability>,
}

impl Collect {
    fn add(
        &mut self,
        feature: &str,
        level: CapabilityLevel,
        reason: Option<&str>,
        part: Option<&str>,
        target: Option<String>,
    ) {
        let c = self
            .features
            .entry(feature.to_string())
            .or_insert_with(|| Capability {
                feature: feature.to_string(),
                level,
                count: 0,
                reason: reason.map(str::to_string),
                parts: Vec::new(),
                targets: Vec::new(),
            });
        c.count += 1;
        if let Some(p) = part {
            if c.parts.len() < MAX_LISTED && !c.parts.iter().any(|x| x == p) {
                c.parts.push(p.to_string());
            }
        }
        if let Some(t) = target {
            if c.targets.len() < MAX_LISTED {
                c.targets.push(t);
            }
        }
    }

    /// One entry for every part whose name starts with `prefix`.
    fn parts(
        &mut self,
        pkg: &OfficePackage,
        prefix: &str,
        feature: &str,
        level: CapabilityLevel,
        reason: &str,
    ) {
        let names: Vec<String> = pkg
            .part_names()
            .filter(|n| {
                let l = n.to_ascii_lowercase();
                l.starts_with(prefix) && !l.contains("/_rels/") && !l.ends_with('/')
            })
            .map(str::to_string)
            .collect();
        for n in names {
            self.add(feature, level, Some(reason), Some(&n), None);
        }
    }
}

use CapabilityLevel::{Editable, PreviewOnly, Unsupported};

/// The capability map of a package.
pub fn inspect_capabilities(bytes: &[u8]) -> Result<CapabilityMap, OfficeError> {
    let pkg = match OfficePackage::from_bytes(bytes) {
        Ok(p) => p,
        Err(OfficeError::Encrypted) => return Ok(encrypted_map(OfficeKind::Unknown)),
        Err(e) => return Err(e),
    };
    capabilities_of(&pkg)
}

fn encrypted_map(kind: OfficeKind) -> CapabilityMap {
    CapabilityMap {
        kind,
        level: Unsupported,
        reason: Some(
            "This document is protected with a password. Pill keeps it as it is but cannot open it."
                .into(),
        ),
        operations: Vec::new(),
        features: vec![Capability {
            feature: "encryption".into(),
            level: Unsupported,
            count: 1,
            reason: Some("Encrypted with a password.".into()),
            parts: Vec::new(),
            targets: Vec::new(),
        }],
    }
}

pub(crate) fn capabilities_of(pkg: &OfficePackage) -> Result<CapabilityMap, OfficeError> {
    let audit = &pkg.audit;
    if audit.is_encrypted {
        return Ok(encrypted_map(audit.kind));
    }
    let readable = matches!(
        audit.kind,
        OfficeKind::Xlsx | OfficeKind::Docx | OfficeKind::Pptx
    );
    if !readable {
        return Ok(CapabilityMap {
            kind: audit.kind,
            level: Unsupported,
            reason: Some(match audit.kind {
                OfficeKind::Xlsb => {
                    "Binary workbooks (.xlsb) are kept as they are but cannot be opened here."
                        .into()
                }
                _ => "This is not a Word, Excel or PowerPoint (Office Open XML) document.".into(),
            }),
            operations: Vec::new(),
            features: Vec::new(),
        });
    }
    let mut c = Collect::default();

    // Across every kind.
    if audit.has_macros {
        let reason = "Contains macros. Pill never runs them and keeps them unchanged.";
        let names: Vec<String> = pkg
            .part_names()
            .filter(|n| n.to_ascii_lowercase().contains("vba"))
            .map(str::to_string)
            .collect();
        if names.is_empty() {
            c.add("macros", Unsupported, Some(reason), None, None);
        }
        for n in names {
            c.add("macros", Unsupported, Some(reason), Some(&n), None);
        }
    }
    let ole_reason =
        "Objects from other programs are kept as they are but cannot be shown or edited.";
    for n in pkg.part_names().map(str::to_string).collect::<Vec<_>>() {
        let l = n.to_ascii_lowercase();
        if l.contains("/embeddings/") && !l.ends_with('/') {
            c.add(
                "embedded_objects",
                Unsupported,
                Some(ole_reason),
                Some(&n),
                None,
            );
        }
        if l.starts_with("customxml/")
            && l.ends_with(".xml")
            && !l.contains("/_rels/")
            && !l.contains("itemprops")
        {
            c.add(
                "custom_xml",
                PreviewOnly,
                Some("Custom data is kept unchanged."),
                Some(&n),
                None,
            );
        }
    }
    if audit
        .complex_features
        .contains(&ComplexFeature::EmbeddedOle)
        && !c.features.contains_key("embedded_objects")
    {
        c.add(
            "embedded_objects",
            Unsupported,
            Some(ole_reason),
            None,
            None,
        );
    }
    for link in audit
        .external_relationships
        .iter()
        .filter(|l| !l.rel_type.ends_with("/hyperlink"))
    {
        c.add(
            "external_content",
            PreviewOnly,
            Some("Linked outside content is kept but never fetched."),
            Some(&link.source_part),
            None,
        );
    }
    for p in audit.dtd_parts() {
        c.add(
            "dtd_parts",
            Unsupported,
            Some("Parts with document type declarations are kept unread."),
            Some(p),
            None,
        );
    }

    match audit.kind {
        OfficeKind::Xlsx => xlsx_features(pkg, &mut c)?,
        OfficeKind::Docx => docx_features(pkg, &mut c)?,
        OfficeKind::Pptx => pptx_features(pkg, &mut c)?,
        _ => {}
    }

    let (level, reason) = if audit.has_digital_signatures {
        (
            PreviewOnly,
            Some(
                "This document is digitally signed. Editing it would break the signature."
                    .to_string(),
            ),
        )
    } else if !audit.oversized_xml_parts.is_empty()
        && audit.recommended_tier != crate::RecommendedTier::InstantSafe
    {
        (
            PreviewOnly,
            Some("Parts of this document are too large to edit safely here.".to_string()),
        )
    } else {
        (Editable, None)
    };
    if audit.has_digital_signatures {
        c.add(
            "digital_signature",
            PreviewOnly,
            Some("Signed: editing would invalidate the signature."),
            None,
            None,
        );
    }
    let operations = if level == Editable {
        match audit.kind {
            OfficeKind::Xlsx => XLSX_OPS.iter(),
            OfficeKind::Docx => DOCX_OPS.iter(),
            _ => PPTX_OPS.iter(),
        }
        .map(|s| s.to_string())
        .collect()
    } else {
        Vec::new()
    };
    let mut features: Vec<Capability> = c.features.into_values().collect();
    features.sort_by(|a, b| a.level.cmp(&b.level).then(a.feature.cmp(&b.feature)));
    Ok(CapabilityMap {
        kind: audit.kind,
        level,
        reason,
        operations,
        features,
    })
}

fn xlsx_features(pkg: &OfficePackage, c: &mut Collect) -> Result<(), OfficeError> {
    let wb = xlsx::load_workbook(pkg)?;
    for s in &wb.sheets {
        let target = Some(format!("sheet:{}", s.name));
        match s.kind {
            xlsx::SheetKind::Worksheet => {
                c.add("cells", Editable, None, Some(&s.part), target.clone());
                let Some(doc) = pkg.xml_opt(&s.part)? else {
                    continue;
                };
                for e in doc.root.elements() {
                    match e.local_name() {
                        // The rules are kept as written, but a cell edit never
                        // touches them: they name no target, so the sheet's
                        // cells stay editable (as with array formulas below).
                        "conditionalFormatting" => c.add(
                            "conditional_formatting",
                            PreviewOnly,
                            Some("Conditional formatting rules are kept; edit them in Excel."),
                            Some(&s.part),
                            None,
                        ),
                        "dataValidations" => c.add(
                            "data_validation",
                            PreviewOnly,
                            Some("Data validation rules are kept; edit them in Excel."),
                            Some(&s.part),
                            None,
                        ),
                        "mergeCells" => c.add(
                            "merged_cells",
                            Editable,
                            None,
                            Some(&s.part),
                            target.clone(),
                        ),
                        _ => {}
                    }
                }
                let mut arrays = 0;
                let mut tables = 0;
                xlsx::visit_cells(&doc, &[], |cell| match cell.formula_type.as_deref() {
                    Some("array") => arrays += 1,
                    Some("dataTable") => tables += 1,
                    _ => {}
                });
                for _ in 0..arrays {
                    c.add(
                        "array_formulas",
                        PreviewOnly,
                        Some("Array formulas are kept; their cells cannot be edited here."),
                        Some(&s.part),
                        None,
                    );
                }
                for _ in 0..tables {
                    c.add(
                        "data_tables",
                        PreviewOnly,
                        Some("What-if data tables are kept; edit them in Excel."),
                        Some(&s.part),
                        None,
                    );
                }
            }
            xlsx::SheetKind::Chartsheet => c.add(
                "chart_sheets",
                PreviewOnly,
                Some("Chart sheets are shown and kept; edit them in Excel."),
                Some(&s.part),
                target,
            ),
            _ => c.add(
                "macro_sheets",
                Unsupported,
                Some("Macro and dialog sheets are kept unchanged and never run."),
                Some(&s.part),
                target,
            ),
        }
    }
    c.parts(
        pkg,
        "xl/charts/chart",
        "charts",
        PreviewOnly,
        "Charts are shown and kept; edit them in Excel.",
    );
    c.parts(
        pkg,
        "xl/pivottables/",
        "pivot_tables",
        PreviewOnly,
        "Pivot tables are shown and kept; edit them in Excel.",
    );
    c.parts(
        pkg,
        "xl/tables/",
        "tables",
        Editable,
        "Table cells are editable; header and totals rows are kept.",
    );
    c.parts(
        pkg,
        "xl/drawings/drawing",
        "drawings",
        PreviewOnly,
        "Pictures and shapes are shown and kept.",
    );
    c.parts(
        pkg,
        "xl/comments",
        "comments",
        PreviewOnly,
        "Comments are shown and kept.",
    );
    c.parts(
        pkg,
        "xl/threadedcomments/",
        "comments",
        PreviewOnly,
        "Comments are shown and kept.",
    );
    c.parts(
        pkg,
        "xl/externallinks/",
        "external_workbooks",
        PreviewOnly,
        "Links to other workbooks are kept but never followed.",
    );
    c.parts(
        pkg,
        "xl/slicers/",
        "slicers",
        PreviewOnly,
        "Slicers are kept; edit them in Excel.",
    );
    c.parts(
        pkg,
        "xl/timelines/",
        "slicers",
        PreviewOnly,
        "Timelines are kept; edit them in Excel.",
    );
    c.parts(
        pkg,
        "xl/connections",
        "data_connections",
        PreviewOnly,
        "Data connections are kept and never refreshed.",
    );
    Ok(())
}

fn docx_features(pkg: &OfficePackage, c: &mut Collect) -> Result<(), OfficeError> {
    let loaded = docx::load_document(pkg)?;
    let doc = &loaded.doc;
    for (k, (b, guard)) in docx::body_blocks_guarded(docx::body(doc)?)
        .into_iter()
        .enumerate()
    {
        let target = Some(format!("block:{k}"));
        let feature = if b.local_name() == "tbl" {
            "tables"
        } else {
            "paragraphs"
        };
        match guard {
            Some(why) => c.add(
                "protected_content",
                PreviewOnly,
                Some(&format!("Text inside {why} is kept; edit it in Word.")),
                Some(&loaded.main),
                target,
            ),
            None => c.add(feature, Editable, None, Some(&loaded.main), target),
        }
    }
    let mut fields = 0usize;
    let mut toc = false;
    let mut text_boxes = 0usize;
    let mut drawings = 0usize;
    let mut equations = 0usize;
    for e in doc.root.descendants() {
        match e.local_name() {
            "fldSimple" => fields += 1,
            "fldChar" if e.attr_prefixed("fldCharType") == Some("begin") => fields += 1,
            "instrText" if e.text().trim_start().starts_with("TOC") => toc = true,
            "docPartGallery"
                if e.attr_prefixed("val")
                    .is_some_and(|v| v.contains("Table of Contents")) =>
            {
                toc = true
            }
            "txbxContent" => text_boxes += 1,
            "drawing" | "pict" => drawings += 1,
            "oMath" => equations += 1,
            _ => {}
        }
    }
    let main = loaded.main.as_str();
    for _ in 0..fields {
        c.add(
            "fields",
            PreviewOnly,
            Some("Fields (page numbers, dates, references) are kept; update them in Word."),
            Some(main),
            None,
        );
    }
    if toc {
        c.add(
            "table_of_contents",
            PreviewOnly,
            Some("The table of contents is kept; update it in Word."),
            Some(main),
            None,
        );
    }
    for _ in 0..text_boxes {
        c.add(
            "text_boxes",
            PreviewOnly,
            Some("Text boxes are shown and kept; edit them in Word."),
            Some(main),
            None,
        );
    }
    for _ in 0..drawings {
        c.add(
            "images",
            PreviewOnly,
            Some("Pictures and drawings are shown and kept."),
            Some(main),
            None,
        );
    }
    for _ in 0..equations {
        c.add(
            "equations",
            PreviewOnly,
            Some("Equations are shown and kept; edit them in Word."),
            Some(main),
            None,
        );
    }
    let tracked = docx::tracked_changes_of(doc);
    let n = tracked.insertions_count
        + tracked.deletions_count
        + tracked.moves_count
        + tracked.formatting_changes_count;
    for _ in 0..n {
        c.add(
            "tracked_changes",
            PreviewOnly,
            Some("Tracked changes are kept; accept or reject them in Word."),
            Some(main),
            None,
        );
    }
    for chunk in docx::alt_chunks_of(pkg, main, doc)? {
        c.add(
            "alt_chunks",
            Unsupported,
            Some("Embedded content in another format, converted only by Word, is kept unread."),
            chunk.part.as_deref(),
            None,
        );
    }
    c.parts(
        pkg,
        "word/header",
        "headers_footers",
        PreviewOnly,
        "Headers and footers are shown and kept; edit them in Word.",
    );
    c.parts(
        pkg,
        "word/footer",
        "headers_footers",
        PreviewOnly,
        "Headers and footers are shown and kept; edit them in Word.",
    );
    for (prefix, feature) in [
        ("word/footnotes", "footnotes"),
        ("word/endnotes", "endnotes"),
    ] {
        let names: Vec<String> = pkg
            .part_names()
            .filter(|n| n.to_ascii_lowercase().starts_with(prefix))
            .map(str::to_string)
            .collect();
        for n in names {
            if let Some(d) = pkg.xml_opt(&n)? {
                // Every footnotes part holds separator notes; count real ones.
                let real = d
                    .root
                    .elements()
                    .filter(|e| e.attr_prefixed("type").is_none_or(|t| t == "normal"))
                    .count();
                for _ in 0..real {
                    c.add(
                        feature,
                        PreviewOnly,
                        Some("Footnotes and endnotes are shown and kept; edit them in Word."),
                        Some(&n),
                        None,
                    );
                }
            }
        }
    }
    let comments = docx::comments_of(pkg, main)?;
    for _ in &comments {
        c.add(
            "comments",
            PreviewOnly,
            Some("Comments are shown and kept."),
            None,
            None,
        );
    }
    c.parts(
        pkg,
        "word/charts/chart",
        "charts",
        PreviewOnly,
        "Charts are shown and kept; edit them in Word.",
    );
    c.parts(
        pkg,
        "word/diagrams/data",
        "smart_art",
        PreviewOnly,
        "SmartArt is shown and kept; edit it in Word.",
    );
    Ok(())
}

fn pptx_features(pkg: &OfficePackage, c: &mut Collect) -> Result<(), OfficeError> {
    let deck = pptx::load_deck(pkg)?;
    for (k, s) in deck.slides.iter().enumerate() {
        c.add(
            "slides",
            Editable,
            None,
            Some(&s.part),
            Some(format!("slide:{k}")),
        );
        let Some(doc) = pkg.xml_opt(&s.part)? else {
            continue;
        };
        if pptx::notes_part(pkg, &s.part)?.is_some() {
            c.add(
                "speaker_notes",
                Editable,
                None,
                None,
                Some(format!("slide:{k}")),
            );
        }
        if doc.root.child("timing").is_some() {
            c.add(
                "animations",
                PreviewOnly,
                Some("Animations are kept; animated shapes cannot be deleted here."),
                Some(&s.part),
                Some(format!("slide:{k}")),
            );
        }
        let Some(tree) = pptx::sp_tree(&doc) else {
            continue;
        };
        // Media is counted once per shape that plays it; its relationships
        // (a video or audio one and a media one each) only when no shape
        // on the slide was counted.
        let mut media_shapes = false;
        for (n, shape) in pptx::top_shapes(tree).into_iter().enumerate() {
            let id = pptx::shape_id(shape).map_or_else(|| format!("index:{n}"), |i| i.to_string());
            let target = Some(format!("slide:{k}/shape:{id}"));
            let (feature, level, reason) = classify_shape(shape);
            media_shapes |= feature == "media";
            c.add(feature, level, reason, Some(&s.part), target);
        }
        for r in pkg.rels_for(&s.part)? {
            let t = r.rel_type.rsplit('/').next().unwrap_or_default();
            if !media_shapes && matches!(t, "video" | "audio" | "media") {
                c.add(
                    "media",
                    PreviewOnly,
                    Some("Video and audio are kept and played in PowerPoint."),
                    Some(&r.target),
                    Some(format!("slide:{k}")),
                );
            }
            if t == "comments" || t.ends_with("comments") {
                c.add(
                    "comments",
                    PreviewOnly,
                    Some("Comments are shown and kept."),
                    Some(&r.target),
                    Some(format!("slide:{k}")),
                );
            }
        }
    }
    c.parts(
        pkg,
        "ppt/slidemasters/slidemaster",
        "masters_and_layouts",
        PreviewOnly,
        "Masters, layouts and themes are shown and kept; edit them in PowerPoint.",
    );
    c.parts(
        pkg,
        "ppt/slidelayouts/slidelayout",
        "masters_and_layouts",
        PreviewOnly,
        "Masters, layouts and themes are shown and kept; edit them in PowerPoint.",
    );
    c.parts(
        pkg,
        "ppt/theme/theme",
        "masters_and_layouts",
        PreviewOnly,
        "Masters, layouts and themes are shown and kept; edit them in PowerPoint.",
    );
    Ok(())
}

/// What a top-level slide shape is and how far it may be edited: the one
/// classification the capability map reports and the shape operations
/// enforce.
pub(crate) fn classify_shape(
    shape: &crate::xml::Element,
) -> (&'static str, CapabilityLevel, Option<&'static str>) {
    match shape.local_name() {
        "sp" if shape.child("txBody").is_some() => ("text_shapes", Editable, None),
        "sp" => ("shapes", Editable, None),
        "pic" => {
            let media = shape.descendants().into_iter().any(|e| {
                matches!(
                    e.local_name(),
                    "videoFile" | "audioFile" | "wavAudioFile" | "quickTimeFile" | "media"
                )
            });
            if media {
                (
                    "media",
                    PreviewOnly,
                    Some("Video and audio are kept and played in PowerPoint."),
                )
            } else {
                ("pictures", Editable, None)
            }
        }
        "cxnSp" => ("connectors", Editable, None),
        "grpSp" => (
            "groups",
            PreviewOnly,
            Some("Grouped shapes are shown and kept; edit them in PowerPoint."),
        ),
        "graphicFrame" => {
            let uri = shape
                .descendants()
                .into_iter()
                .find(|e| e.local_name() == "graphicData")
                .and_then(|g| g.attr("uri"))
                .unwrap_or_default()
                .to_string();
            if uri.ends_with("/chart") || uri.contains("chartex") {
                (
                    "charts",
                    PreviewOnly,
                    Some("Charts are shown and kept; edit them in PowerPoint."),
                )
            } else if uri.ends_with("/table") {
                (
                    "tables",
                    PreviewOnly,
                    Some("Tables are shown and kept; edit them in PowerPoint."),
                )
            } else if uri.ends_with("/diagram") {
                (
                    "smart_art",
                    PreviewOnly,
                    Some("SmartArt is shown and kept; edit it in PowerPoint."),
                )
            } else if uri.ends_with("/ole") {
                (
                    "embedded_objects",
                    Unsupported,
                    Some("Objects from other programs are kept as they are but cannot be shown or edited."),
                )
            } else {
                (
                    "graphic_frames",
                    PreviewOnly,
                    Some("This object is shown and kept."),
                )
            }
        }
        "contentPart" => ("ink", PreviewOnly, Some("Ink is shown and kept.")),
        _ => (
            "alternate_content",
            PreviewOnly,
            Some("This object is shown and kept."),
        ),
    }
}
