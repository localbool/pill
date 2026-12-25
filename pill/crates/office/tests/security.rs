//! The validator's security boundaries.

mod common;

use common::*;
use pill_office::{
    apply_patches, apply_patches_with_limits, audit_package, audit_package_with_limits,
    diff_packages, inspect_docx, inspect_xlsx, xlsx::SheetSelector, AltChunk, CellValue,
    ComplexFeature, Container, OfficeChange, OfficeError, OfficeKind, OfficePackage, OfficePatch,
    PackageLimits, PatchError, RecommendedTier,
};

fn set_b2() -> OfficePatch {
    OfficePatch::XlsxSetCell {
        sheet: SheetSelector::Name("Sales".into()),
        cell: "B2".into(),
        value: Some(CellValue::Number(1.0)),
        formula: None,
        expect: None,
    }
}

#[test]
fn zip_bomb_ratio_is_refused() {
    let mut parts = xlsx_parts(&XlsxOpts::default());
    parts.push(("xl/bomb.bin".into(), vec![0u8; 10 * 1024 * 1024]));
    let err = audit_package(&zip_of(&parts)).unwrap_err();
    assert!(
        matches!(err, OfficeError::CompressionRatio { ref entry, .. } if entry == "xl/bomb.bin"),
        "{err:?}"
    );
}

#[test]
fn uncompressed_caps_are_enforced() {
    let mut parts = xlsx_parts(&XlsxOpts::default());
    parts.push(("xl/big.bin".into(), vec![7u8; 2 * 1024 * 1024]));
    let bytes = zip_of(&parts);
    let entry_cap = PackageLimits {
        max_entry_uncompressed: 1024 * 1024,
        max_compression_ratio: f64::INFINITY,
        ..PackageLimits::default()
    };
    assert!(matches!(
        audit_package_with_limits(&bytes, &entry_cap),
        Err(OfficeError::EntryTooLarge { .. })
    ));
    let total_cap = PackageLimits {
        max_total_uncompressed: 1024 * 1024,
        max_compression_ratio: f64::INFINITY,
        ..PackageLimits::default()
    };
    assert!(matches!(
        audit_package_with_limits(&bytes, &total_cap),
        Err(OfficeError::TotalTooLarge { .. })
    ));
}

#[test]
fn too_many_entries_is_refused() {
    let limits = PackageLimits {
        max_entries: 5,
        ..PackageLimits::default()
    };
    assert!(matches!(
        audit_package_with_limits(&xlsx(), &limits),
        Err(OfficeError::TooManyEntries { .. })
    ));
}

#[test]
fn lying_sizes_are_refused() {
    // Shrink the declared uncompressed size of one entry in both headers.
    let mut parts = xlsx_parts(&XlsxOpts::default());
    parts.push((
        "liar.xml".into(),
        b"<a>"
            .iter()
            .chain(&[b'x'; 4096])
            .chain(b"</a>")
            .copied()
            .collect(),
    ));
    let mut bytes = zip_of(&parts);
    let name = b"liar.xml";
    let mut patched = 0;
    let mut i = 0;
    while i + 46 < bytes.len() {
        let sig = u32::from_le_bytes([bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3]]);
        if sig == 0x0403_4b50 {
            let n = u16::from_le_bytes([bytes[i + 26], bytes[i + 27]]) as usize;
            if &bytes[i + 30..i + 30 + n] == name {
                bytes[i + 22..i + 26].copy_from_slice(&16u32.to_le_bytes());
                patched += 1;
            }
        } else if sig == 0x0201_4b50 {
            let n = u16::from_le_bytes([bytes[i + 28], bytes[i + 29]]) as usize;
            if &bytes[i + 46..i + 46 + n] == name {
                bytes[i + 24..i + 28].copy_from_slice(&16u32.to_le_bytes());
                patched += 1;
            }
        }
        i += 1;
    }
    assert_eq!(patched, 2);
    assert!(audit_package(&bytes).is_err());
}

#[test]
fn path_traversal_and_absolute_paths_are_refused() {
    for (marker, evil) in [
        (&b"QQ/evil.xml"[..], &b"../evil.xml"[..]),
        (b"Xetc/passwd", b"/etc/passwd"),
        (b"aQb.xml", b"a\\b.xml"),
        (b"QQ/x/QQ/y.xml", b"../x/../y.xml"),
    ] {
        let mut parts = xlsx_parts(&XlsxOpts::default());
        parts.push((
            String::from_utf8(marker.to_vec()).unwrap(),
            b"<a/>".to_vec(),
        ));
        let bytes = forge(zip_of(&parts), marker, evil);
        let err = audit_package(&bytes).unwrap_err();
        assert!(
            matches!(err, OfficeError::UnsafePath(_)),
            "{:?}: {err:?}",
            String::from_utf8_lossy(evil)
        );
    }
}

#[test]
fn duplicate_entries_are_refused() {
    let mut parts = xlsx_parts(&XlsxOpts::default());
    parts.push(("dupA.xml".into(), b"<a/>".to_vec()));
    parts.push(("dupB.xml".into(), b"<b/>".to_vec()));
    let bytes = forge(zip_of(&parts), b"dupB.xml", b"dupA.xml");
    assert!(matches!(
        audit_package(&bytes),
        Err(OfficeError::DuplicateEntry(_))
    ));

    let mut parts = xlsx_parts(&XlsxOpts::default());
    parts.push(("xl/Styles.xml".into(), b"<a/>".to_vec()));
    assert!(matches!(
        audit_package(&zip_of(&parts)),
        Err(OfficeError::DuplicateEntry(_))
    ));
}

#[test]
fn dtd_and_entities_are_refused() {
    let xxe = r#"<?xml version="1.0"?><!DOCTYPE w:document [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><w:document xmlns:w="x"><w:body><w:p><w:r><w:t>&xxe;</w:t></w:r></w:p></w:body></w:document>"#;
    let laughs = r#"<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;">]><lolz>&lol2;</lolz>"#;
    for bad in [xxe, laughs] {
        let parts: Parts = docx_parts(false)
            .into_iter()
            .map(|(n, d)| {
                if n == "word/document.xml" {
                    (n, bad.as_bytes().to_vec())
                } else {
                    (n, d)
                }
            })
            .collect();
        let err = audit_package(&zip_of(&parts)).unwrap_err();
        assert!(
            matches!(err, OfficeError::XmlDtd(ref p) if p == "word/document.xml"),
            "{err:?}"
        );
    }
    // Even in a part nobody reads.
    let mut parts = xlsx_parts(&XlsxOpts::default());
    parts.push(part(
        "customXml/item2.xml",
        "<!DOCTYPE x SYSTEM \"http://evil/x.dtd\"><x/>",
    ));
    assert!(matches!(
        audit_package(&zip_of(&parts)),
        Err(OfficeError::XmlDtd(_))
    ));
}

#[test]
fn deep_xml_is_refused() {
    let deep = format!("{}{}", "<a>".repeat(200), "</a>".repeat(200));
    let mut parts = xlsx_parts(&XlsxOpts::default());
    parts.push(part("customXml/deep.xml", &deep));
    assert!(matches!(
        audit_package(&zip_of(&parts)),
        Err(OfficeError::XmlTooDeep { .. })
    ));
}

#[test]
fn malformed_xml_is_refused() {
    let mut parts = xlsx_parts(&XlsxOpts::default());
    parts.push(part("customXml/bad.xml", "<a><b></a>"));
    assert!(matches!(
        audit_package(&zip_of(&parts)),
        Err(OfficeError::MalformedXml { .. })
    ));
}

fn cfb(encrypted: bool) -> Vec<u8> {
    let mut v = vec![0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
    v.extend(vec![0u8; 504]);
    let stream = if encrypted {
        "EncryptedPackage"
    } else {
        "WordDocument"
    };
    v.extend(stream.encode_utf16().flat_map(u16::to_le_bytes));
    v.extend(vec![0u8; 512]);
    v
}

#[test]
fn encrypted_ole_package_is_detected_and_protected() {
    let bytes = cfb(true);
    let audit = audit_package(&bytes).unwrap();
    assert!(audit.is_encrypted);
    assert_eq!(audit.container, Container::Cfb);
    assert_eq!(audit.recommended_tier, RecommendedTier::ReadOnlyInspect);
    assert!(matches!(
        OfficePackage::from_bytes(&bytes),
        Err(OfficeError::Encrypted)
    ));
    assert!(matches!(inspect_xlsx(&bytes), Err(OfficeError::Encrypted)));
    assert!(matches!(
        apply_patches(&bytes, &[set_b2()]),
        Err(PatchError::ProtectedPackage(_))
    ));

    let legacy = audit_package(&cfb(false)).unwrap();
    assert!(!legacy.is_encrypted);
    assert_eq!(legacy.container, Container::Cfb);
    assert_eq!(legacy.kind, OfficeKind::Unknown);
}

#[test]
fn macros_and_signatures_are_classified() {
    let macro_book = zip_of(&xlsx_parts(&XlsxOpts {
        chart: false,
        main_type: SHEET_MACRO,
        extra: vec![(
            "xl/vbaProject.bin".into(),
            b"\xd0\xcf\x11\xe0 not really".to_vec(),
        )],
    }));
    let audit = audit_package(&macro_book).unwrap();
    assert_eq!(audit.kind, OfficeKind::Xlsx);
    assert!(audit.has_macros);
    assert_eq!(audit.recommended_tier, RecommendedTier::CollaboraPreferred);

    let signed = zip_of(&xlsx_parts(&XlsxOpts {
        chart: false,
        extra: vec![part(
            "_xmlsignatures/sig1.xml",
            "<Signature xmlns=\"http://www.w3.org/2000/09/xmldsig#\"/>",
        )],
        ..XlsxOpts::default()
    }));
    let audit = audit_package(&signed).unwrap();
    assert!(audit.has_digital_signatures);
    assert_eq!(audit.recommended_tier, RecommendedTier::ReadOnlyInspect);
    assert!(matches!(
        apply_patches(&signed, &[set_b2()]),
        Err(PatchError::ProtectedPackage(_))
    ));
}

#[test]
fn classification_and_tiers() {
    let plain = audit_package(&plain_xlsx()).unwrap();
    assert_eq!(plain.kind, OfficeKind::Xlsx);
    assert_eq!(plain.container, Container::Zip);
    assert_eq!(plain.main_part.as_deref(), Some("xl/workbook.xml"));
    assert!(!plain.is_encrypted && !plain.has_macros && !plain.has_digital_signatures);
    assert_eq!(plain.complex_features, vec![ComplexFeature::CustomXml]);
    assert_eq!(plain.recommended_tier, RecommendedTier::InstantSafe);
    assert_eq!(plain.entry_hashes.len(), plain.entry_count);
    assert!(plain.entry_hashes.values().all(|h| h.len() == 64));

    let charted = audit_package(&xlsx()).unwrap();
    assert!(charted.complex_features.contains(&ComplexFeature::Chart));
    assert!(charted.complex_features.contains(&ComplexFeature::Drawing));
    assert_eq!(
        charted.recommended_tier,
        RecommendedTier::CollaboraPreferred
    );

    let doc = audit_package(&docx(false)).unwrap();
    assert_eq!(doc.kind, OfficeKind::Docx);
    assert_eq!(doc.complex_features, vec![ComplexFeature::Comments]);
    assert_eq!(doc.recommended_tier, RecommendedTier::InstantSafe);

    let tracked = audit_package(&docx(true)).unwrap();
    assert!(tracked
        .complex_features
        .contains(&ComplexFeature::TrackedChanges));
    assert_eq!(
        tracked.recommended_tier,
        RecommendedTier::CollaboraPreferred
    );

    let deck = audit_package(&pptx()).unwrap();
    assert_eq!(deck.kind, OfficeKind::Pptx);
    assert_eq!(deck.recommended_tier, RecommendedTier::InstantSafe);

    let not_office = zip_of(&vec![part("readme.txt", "hello")]);
    let audit = audit_package(&not_office).unwrap();
    assert_eq!(audit.kind, OfficeKind::Unknown);
    assert_eq!(audit.recommended_tier, RecommendedTier::ReadOnlyInspect);

    assert!(matches!(
        audit_package(b"not a zip at all"),
        Err(OfficeError::InvalidZip(_))
    ));
}

#[test]
fn audit_serializes() {
    let audit = audit_package(&xlsx()).unwrap();
    let json = serde_json::to_value(&audit).unwrap();
    assert_eq!(json["kind"], "xlsx");
    assert_eq!(json["recommended_tier"], "collabora_preferred");
    let back: pill_office::PackageAudit = serde_json::from_value(json).unwrap();
    assert_eq!(back, audit);
}

#[test]
fn overlapping_compressed_ranges_are_refused() {
    // Tiny entries whose compressed range is forged to run over a big
    // stored entry: copied raw, each would emit the big entry again.
    let mut parts = xlsx_parts(&XlsxOpts::default());
    for k in 0..3 {
        parts.push((format!("customXml/p{k}.bin"), vec![b'x']));
    }
    parts.push(("xl/media/big.png".into(), vec![7u8; 256 * 1024]));
    let mut bytes = zip_of(&parts);
    for k in 0..3 {
        bytes = forge_overlap(bytes, &format!("customXml/p{k}.bin"), "xl/media/big.png");
    }
    let err = audit_package(&bytes).unwrap_err();
    assert!(matches!(err, OfficeError::OverlappingEntries), "{err:?}");
    assert!(matches!(
        apply_patches(&bytes, &[set_b2()]),
        Err(PatchError::Office(OfficeError::OverlappingEntries))
    ));
}

#[test]
fn prepended_data_is_refused() {
    let mut bytes = b"#!/bin/sh\necho polyglot\n".to_vec();
    bytes.extend(xlsx());
    let err = audit_package(&bytes).unwrap_err();
    assert!(
        matches!(
            err,
            OfficeError::PrependedData { .. } | OfficeError::InvalidZip(_)
        ),
        "{err:?}"
    );
}

#[test]
fn many_small_entries_cannot_add_up_to_a_bomb() {
    let mut parts = xlsx_parts(&XlsxOpts::default());
    for k in 0..20 {
        parts.push((format!("customXml/z{k}.bin"), vec![0u8; 60 * 1024]));
    }
    let limits = PackageLimits {
        ratio_threshold_bytes: 64 * 1024,
        ..PackageLimits::default()
    };
    let err = audit_package_with_limits(&zip_of(&parts), &limits).unwrap_err();
    assert!(
        matches!(err, OfficeError::CompressionRatio { ref entry, .. } if entry == "(whole package)"),
        "{err:?}"
    );
}

#[test]
fn utf16_xml_is_accepted_and_utf16_dtds_are_refused() {
    let mut parts = xlsx_parts(&XlsxOpts::default());
    parts.push((
        "customXml/item2.xml".into(),
        utf16le(
            r#"<?xml version="1.0" encoding="UTF-16"?><r xmlns="urn:x"><v>é</v></r>"#,
            true,
        ),
    ));
    let audit = audit_package(&zip_of(&parts)).unwrap();
    assert_eq!(audit.kind, OfficeKind::Xlsx);

    let dtd = r#"<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><xml>&e;</xml>"#;
    for (name, bom) in [
        ("xl/drawings/vmlDrawing9.vml", true),
        ("xl/printerSettings/blob.bin", false),
        ("customXml/item3.xml", true),
    ] {
        let mut parts = xlsx_parts(&XlsxOpts::default());
        parts.push((name.into(), utf16le(dtd, bom)));
        let err = audit_package(&zip_of(&parts)).unwrap_err();
        assert!(
            matches!(err, OfficeError::XmlDtd(ref p) if p == name),
            "{name}: {err:?}"
        );
    }
    // An ASCII DTD in a part with an unknown extension that looks like markup.
    let mut parts = xlsx_parts(&XlsxOpts::default());
    parts.push(part(
        "xl/printerSettings/blob.dat",
        "  <!DOCTYPE x SYSTEM \"http://evil/x.dtd\"><x/>",
    ));
    assert!(matches!(
        audit_package(&zip_of(&parts)),
        Err(OfficeError::XmlDtd(_))
    ));
}

#[test]
fn external_relationships_and_more_classification() {
    let mut parts = xlsx_parts(&XlsxOpts {
        chart: false,
        ..XlsxOpts::default()
    });
    parts.push(part(
        "customXml/_rels/item1.xml.rels",
        r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="http://example.invalid/pixel.png" TargetMode="External"/></Relationships>"#,
    ));
    let audit = audit_package(&zip_of(&parts)).unwrap();
    assert_eq!(audit.external_relationships.len(), 1);
    let ext = &audit.external_relationships[0];
    assert_eq!(
        (
            ext.source_part.as_str(),
            ext.rel_id.as_str(),
            ext.target.as_str()
        ),
        (
            "customXml/item1.xml",
            "rId1",
            "http://example.invalid/pixel.png"
        )
    );
    assert!(!audit.external_relationships_truncated);

    let macro_sheet = zip_of(&xlsx_parts(&XlsxOpts {
        chart: false,
        extra: vec![part(
            "xl/macrosheets/sheet1.xml",
            "<xm:macrosheet xmlns:xm=\"urn:x\"/>",
        )],
        ..XlsxOpts::default()
    }));
    assert!(audit_package(&macro_sheet).unwrap().has_macros);

    let xlsb = zip_of(&xlsx_parts(&XlsxOpts {
        chart: false,
        main_type: "application/vnd.ms-excel.sheet.binary.macroEnabled.main",
        ..XlsxOpts::default()
    }));
    let audit = audit_package(&xlsb).unwrap();
    assert_eq!(audit.kind, OfficeKind::Xlsb);
    assert!(
        !audit.has_macros,
        "every xlsb says macroEnabled; only a VBA project means macros"
    );
    assert_eq!(audit.recommended_tier, RecommendedTier::CollaboraPreferred);
    assert!(matches!(
        inspect_xlsx(&xlsb),
        Err(OfficeError::UnsupportedPackage(_))
    ));

    let signed_by_rel = zip_of(&xlsx_parts(&XlsxOpts {
        chart: false,
        extra: vec![part(
            "docProps/_rels/app.xml.rels",
            r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/package/2006/relationships/digital-signature/origin" Target="../sig/origin.sigs"/></Relationships>"#,
        )],
        ..XlsxOpts::default()
    }));
    assert!(
        audit_package(&signed_by_rel)
            .unwrap()
            .has_digital_signatures
    );
}

// -- R-1: media and alternative-format chunks ---------------------------------

/// The parts with an `<Override>` added to `[Content_Types].xml`.
fn with_override(parts: Parts, part_name: &str, content_type: &str) -> Parts {
    edit(parts, "[Content_Types].xml", |s| {
        s.replace(
            "</Types>",
            &format!(
                "<Override PartName=\"/{part_name}\" ContentType=\"{content_type}\"/></Types>"
            ),
        )
    })
}

const DOCX_MAIN: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
const SVG_11: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">
<svg xmlns="http://www.w3.org/2000/svg" version="1.1" width="10" height="10"><rect width="10" height="10"/></svg>"#;

fn replace_closing_line() -> OfficePatch {
    OfficePatch::DocxReplaceParagraph {
        block_index: 5,
        para_id: None,
        expect_text: "Closing line".into(),
        new_text: "Edited".into(),
        track_changes: false,
        author: None,
        date: None,
    }
}

#[test]
fn merged_document_alt_chunk_is_not_held_to_xml_rules() {
    // The Open XML SDK stores a merged document as raw ZIP bytes under the
    // main document's `+xml` content type.
    let mut parts = with_override(docx_parts(false), "word/afchunk1.dat", DOCX_MAIN);
    parts.push(("word/afchunk1.dat".into(), docx(false)));
    let b = zip_of(&parts);
    let audit = audit_package(&b).unwrap();
    assert_eq!(audit.kind, OfficeKind::Docx);
    assert!(audit.external_dtd_parts.is_empty());
    assert!(audit.oversized_xml_parts.is_empty());
    // The chunk rides along byte for byte through a patch.
    let out = apply_patches(&b, &[replace_closing_line()]).unwrap();
    assert_eq!(
        raw_entry(&out.bytes, "word/afchunk1.dat"),
        raw_entry(&b, "word/afchunk1.dat")
    );

    // Markup behind an XML content type is still held to XML rules.
    let mut parts = with_override(docx_parts(false), "word/afchunk2.dat", DOCX_MAIN);
    parts.push(part(
        "word/afchunk2.dat",
        "<w:document><w:body></w:document>",
    ));
    assert!(matches!(
        audit_package(&zip_of(&parts)),
        Err(OfficeError::MalformedXml { ref part, .. }) if part == "word/afchunk2.dat"
    ));
}

#[test]
fn html_alt_chunks_with_a_doctype_pass_the_audit() {
    // HTML5: a bare DOCTYPE, and markup that is not well-formed XML.
    let mut parts = with_override(docx_parts(false), "word/afchunk1.htm", "text/html");
    parts.push(part(
        "word/afchunk1.htm",
        "<!DOCTYPE html>\n<html><body><p>Merged<br></body></html>",
    ));
    // HTML 4: an external DTD, listed but not refused.
    parts = with_override(parts, "word/afchunk2.htm", "text/html; charset=utf-8");
    parts.push(part(
        "word/afchunk2.htm",
        r#"<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN" "http://www.w3.org/TR/html4/loose.dtd"><html><body>Old</body></html>"#,
    ));
    let b = zip_of(&parts);
    let audit = audit_package(&b).unwrap();
    assert_eq!(audit.kind, OfficeKind::Docx);
    assert_eq!(
        audit.external_dtd_parts,
        vec!["word/afchunk2.htm".to_string()]
    );
    assert_eq!(
        audit.recommended_tier,
        audit_package(&docx(false)).unwrap().recommended_tier
    );
    let out = apply_patches(&b, &[replace_closing_line()]).unwrap();
    for name in ["word/afchunk1.htm", "word/afchunk2.htm"] {
        assert_eq!(raw_entry(&out.bytes, name), raw_entry(&b, name), "{name}");
    }

    // Entity declarations and internal subsets stay refused in HTML too.
    for bad in [
        "<!DOCTYPE html [<!ENTITY x \"y\">]><html>&x;</html>",
        "<html><!ENTITY x \"y\"></html>",
    ] {
        let mut parts = with_override(docx_parts(false), "word/afchunk3.htm", "text/html");
        parts.push(part("word/afchunk3.htm", bad));
        assert!(
            matches!(audit_package(&zip_of(&parts)), Err(OfficeError::XmlDtd(ref p)) if p == "word/afchunk3.htm"),
            "{bad}"
        );
    }
}

#[test]
fn svg_with_an_external_dtd_is_listed_not_fatal() {
    let parts = edit(pptx_parts(), "[Content_Types].xml", |s| {
        s.replace(
            "<Default Extension=\"png\"",
            "<Default Extension=\"svg\" ContentType=\"image/svg+xml\"/><Default Extension=\"png\"",
        )
    });
    let mut with_svg = parts.clone();
    with_svg.push(part("ppt/media/image2.svg", SVG_11));
    let b = zip_of(&with_svg);
    let audit = audit_package(&b).unwrap();
    assert_eq!(audit.kind, OfficeKind::Pptx);
    assert_eq!(
        audit.external_dtd_parts,
        vec!["ppt/media/image2.svg".to_string()]
    );
    assert_eq!(
        audit.recommended_tier,
        audit_package(&pptx()).unwrap().recommended_tier
    );
    // The deck stays editable and the image is kept byte for byte.
    let out = apply_patches(
        &b,
        &[OfficePatch::PptxReplaceText {
            slide_index: 0,
            shape_index: 0,
            expect_text: "Welcome".into(),
            new_text: "Hello".into(),
        }],
    )
    .unwrap();
    assert_eq!(
        raw_entry(&out.bytes, "ppt/media/image2.svg"),
        raw_entry(&b, "ppt/media/image2.svg")
    );

    // An SVG that declares external or nested entities, or any other
    // internal subset, is refused (plain literal entities are listed: see
    // `illustrator_svgs_are_listed_not_fatal`).
    for bad in [
        r#"<!DOCTYPE svg [<!ENTITY a SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg">&a;</svg>"#,
        r#"<!DOCTYPE svg [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;">]><svg xmlns="http://www.w3.org/2000/svg">&b;</svg>"#,
        r#"<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "svg11.dtd" [ <!ATTLIST svg x CDATA "y"> ]><svg/>"#,
    ] {
        let mut p = parts.clone();
        p.push(part("ppt/media/image3.svg", bad));
        assert!(
            matches!(audit_package(&zip_of(&p)), Err(OfficeError::XmlDtd(ref n)) if n == "ppt/media/image3.svg"),
            "{bad}"
        );
    }
    // A plain SVG is checked as XML and not listed.
    let mut p = parts.clone();
    p.push(part(
        "ppt/media/image4.svg",
        r#"<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>"#,
    ));
    assert!(audit_package(&zip_of(&p))
        .unwrap()
        .external_dtd_parts
        .is_empty());
    // An external DTD in a part that is XML by name is still refused.
    let mut p = parts;
    p.push(part("ppt/media/image5.xml", SVG_11));
    assert!(matches!(
        audit_package(&zip_of(&p)),
        Err(OfficeError::XmlDtd(ref n)) if n == "ppt/media/image5.xml"
    ));
}

#[test]
fn parts_over_the_node_budget_downgrade_the_tier() {
    let rows: String = (10..1010)
        .map(|r| format!("<row r=\"{r}\"><c r=\"A{r}\"><v>1</v></c></row>"))
        .collect();
    let parts = edit(
        xlsx_parts(&XlsxOpts {
            chart: false,
            ..XlsxOpts::default()
        }),
        "xl/worksheets/sheet1.xml",
        |s| s.replace("</sheetData>", &format!("{rows}</sheetData>")),
    );
    let b = zip_of(&parts);
    assert_eq!(
        audit_package(&b).unwrap().recommended_tier,
        RecommendedTier::InstantSafe
    );
    // Each added row is six nodes (three elements, two attributes and a
    // text node): 6,000 nodes is well over a 2,000-node budget.
    let limits = PackageLimits {
        max_xml_nodes: 2_000,
        ..PackageLimits::default()
    };
    let audit = audit_package_with_limits(&b, &limits).unwrap();
    assert_eq!(
        audit.oversized_xml_parts,
        vec!["xl/worksheets/sheet1.xml".to_string()]
    );
    assert_eq!(audit.recommended_tier, RecommendedTier::CollaboraPreferred);
    // What the audit warns about is what inspection then refuses.
    assert!(matches!(
        apply_patches_with_limits(&b, &[set_b2()], &limits),
        Err(PatchError::Office(OfficeError::XmlTooLarge { .. }))
    ));
}

#[test]
fn attribute_floods_are_bounded() {
    let attrs: String = (0..2_000).map(|i| format!(" a{i}=\"\"")).collect();
    let parts = edit(
        xlsx_parts(&XlsxOpts::default()),
        "xl/worksheets/sheet1.xml",
        |s| s.replace("<sheetViews>", &format!("<sheetViews{attrs}>")),
    );
    let b = zip_of(&parts);
    assert!(matches!(
        audit_package(&b),
        Err(OfficeError::XmlTooManyAttributes { ref part, limit: 1_024 }) if part == "xl/worksheets/sheet1.xml"
    ));
    // Under a raised per-element cap, attributes still count as nodes.
    let limits = PackageLimits {
        max_xml_attributes: 4_096,
        max_xml_nodes: 1_500,
        ..PackageLimits::default()
    };
    let audit = audit_package_with_limits(&b, &limits).unwrap();
    assert_eq!(
        audit.oversized_xml_parts,
        vec!["xl/worksheets/sheet1.xml".to_string()]
    );
}

#[test]
fn audits_persisted_before_the_newer_fields_still_load() {
    let audit = audit_package(&xlsx()).unwrap();
    let mut v = serde_json::to_value(&audit).unwrap();
    let obj = v.as_object_mut().unwrap();
    for k in [
        "external_relationships",
        "external_relationships_truncated",
        "external_dtd_parts",
        "internal_dtd_parts",
        "oversized_xml_parts",
    ] {
        assert!(obj.remove(k).is_some(), "{k}");
    }
    let back: pill_office::PackageAudit = serde_json::from_value(v).unwrap();
    assert_eq!(back.kind, audit.kind);
    assert!(back.external_dtd_parts.is_empty() && back.oversized_xml_parts.is_empty());
}

#[test]
fn an_external_dtd_on_a_mislabeled_ooxml_part_is_refused() {
    // The main document on a name without `.xml`, declared by content type.
    let renamed = |doctype: &str| -> Parts {
        docx_parts(false)
            .into_iter()
            .map(|(n, d)| match n.as_str() {
                "word/document.xml" => {
                    let s = String::from_utf8(d).unwrap();
                    let s = s.replacen("?>", &format!("?>{doctype}"), 1);
                    ("word/document".to_string(), s.into_bytes())
                }
                "[Content_Types].xml" | "_rels/.rels" => {
                    let s = String::from_utf8(d)
                        .unwrap()
                        .replace("word/document.xml", "word/document");
                    (n, s.into_bytes())
                }
                _ => (n, d),
            })
            .collect()
    };
    // Without a DOCTYPE it is the main part of a document.
    assert_eq!(
        audit_package(&zip_of(&renamed("")))
            .unwrap()
            .main_part
            .as_deref(),
        Some("word/document")
    );
    let err = audit_package(&zip_of(&renamed(
        r#"<!DOCTYPE w:document SYSTEM "http://example.invalid/w.dtd">"#,
    )))
    .unwrap_err();
    assert!(
        matches!(err, OfficeError::XmlDtd(ref p) if p == "word/document"),
        "{err:?}"
    );
}

#[test]
fn parts_declared_xml_in_other_encodings_are_refused() {
    // UCS-4BE: what an XML 1.0 Appendix F autodetecting parser would read
    // as a DTD with an external entity.
    let ucs4be =
        |s: &str| -> Vec<u8> { s.chars().flat_map(|c| (c as u32).to_be_bytes()).collect() };
    let payload = ucs4be(r#"<!DOCTYPE s [<!ENTITY x SYSTEM "file:///etc/passwd">]><s>&x;</s>"#);
    let base = edit(pptx_parts(), "[Content_Types].xml", |s| {
        s.replace(
            "<Default Extension=\"png\"",
            "<Default Extension=\"svg\" ContentType=\"image/svg+xml\"/><Default Extension=\"mp4\" ContentType=\"video/mp4\"/><Default Extension=\"png\"",
        )
    });
    for name in ["ppt/media/image9.svg", "customXml/item9.xml"] {
        let mut parts = base.clone();
        parts.push((name.to_string(), payload.clone()));
        let err = audit_package(&zip_of(&parts)).unwrap_err();
        assert!(
            matches!(err, OfficeError::MalformedXml { ref part, ref reason } if part == name && reason.contains("neither UTF-8 nor UTF-16")),
            "{name}: {err:?}"
        );
    }
    // A binary that happens to start with the same bytes is not XML.
    let mut parts = base;
    let mut mp4 = vec![0x00, 0x00, 0x00, 0x3C];
    mp4.extend_from_slice(b"ftypisom\0\0\x02\0");
    parts.push(("ppt/media/media1.mp4".to_string(), mp4));
    assert_eq!(
        audit_package(&zip_of(&parts)).unwrap().kind,
        OfficeKind::Pptx
    );
}

// -- DL-1A3 -----------------------------------------------------------------

const ILLUSTRATOR_SVG: &str = r##"<?xml version="1.0" encoding="utf-8"?>
<!-- Generator: Adobe Illustrator 24.0.0, SVG Export Plug-In . SVG Version: 6.00 Build 0)  -->
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [
	<!ENTITY ns_extend "http://ns.adobe.com/Extensibility/1.0/">
	<!ENTITY ns_ai "http://ns.adobe.com/AdobeIllustrator/10.0/">
	<!ENTITY ns_graphs "http://ns.adobe.com/Graphs/1.0/">
	<!ENTITY ns_vars "http://ns.adobe.com/Variables/1.0/">
	<!ENTITY ns_imrep "http://ns.adobe.com/ImageReplacement/1.0/">
	<!ENTITY ns_sfw "http://ns.adobe.com/SaveForWeb/1.0/">
	<!ENTITY ns_custom "http://ns.adobe.com/GenericCustomNamespace/1.0/">
	<!ENTITY ns_adobe_xpath "http://ns.adobe.com/XPath/1.0/">
]>
<svg version="1.1" id="Layer_1" xmlns:x="&ns_extend;" xmlns:i="&ns_ai;" xmlns:graph="&ns_graphs;"
	 xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" x="0px" y="0px"
	 width="10px" height="10px" viewBox="0 0 10 10" xml:space="preserve">
<switch>
	<foreignObject requiredExtensions="&ns_ai;" x="0" y="0" width="1" height="1">
		<i:pgfRef  xlink:href="#adobe_illustrator_pgf"></i:pgfRef>
	</foreignObject>
	<g i:extraneous="self"><rect width="10" height="10"/></g>
</switch>
</svg>"##;

fn pptx_with_svg_type() -> Parts {
    edit(pptx_parts(), "[Content_Types].xml", |s| {
        s.replace(
            "<Default Extension=\"png\"",
            "<Default Extension=\"svg\" ContentType=\"image/svg+xml\"/><Default Extension=\"png\"",
        )
    })
}

fn slide_edit() -> OfficePatch {
    OfficePatch::PptxReplaceText {
        slide_index: 0,
        shape_index: 0,
        expect_text: "Welcome".into(),
        new_text: "Hello".into(),
    }
}

#[test]
fn illustrator_svgs_are_listed_not_fatal() {
    let mut parts = pptx_with_svg_type();
    parts.push(part("ppt/media/image2.svg", ILLUSTRATOR_SVG));
    parts.push(part("ppt/media/image3.svg", SVG_11));
    let b = zip_of(&parts);
    let audit = audit_package(&b).unwrap();
    assert_eq!(audit.kind, OfficeKind::Pptx);
    assert_eq!(
        audit.internal_dtd_parts,
        vec!["ppt/media/image2.svg".to_string()]
    );
    assert_eq!(
        audit.external_dtd_parts,
        vec!["ppt/media/image3.svg".to_string()]
    );
    // One list for callers to warn on and keep away from DTD-loading parsers.
    assert_eq!(
        audit.dtd_parts().collect::<Vec<_>>(),
        vec!["ppt/media/image3.svg", "ppt/media/image2.svg"]
    );
    assert_eq!(
        audit.recommended_tier,
        audit_package(&pptx()).unwrap().recommended_tier
    );
    // The deck stays editable and the image is kept byte for byte.
    let out = apply_patches(&b, &[slide_edit()]).unwrap();
    assert_eq!(
        raw_entry(&out.bytes, "ppt/media/image2.svg"),
        raw_entry(&b, "ppt/media/image2.svg")
    );
    // In UTF-16 too.
    let mut p = pptx_with_svg_type();
    p.push((
        "ppt/media/image2.svg".into(),
        utf16le(&ILLUSTRATOR_SVG.replace("utf-8", "utf-16"), true),
    ));
    assert_eq!(
        audit_package(&zip_of(&p)).unwrap().internal_dtd_parts,
        vec!["ppt/media/image2.svg".to_string()]
    );

    // Anything past plain literal entities still fails the whole audit.
    let refs = "&ns_ai;".repeat(65);
    for bad in [
        ILLUSTRATOR_SVG.replace(
            "<!ENTITY ns_sfw \"http://ns.adobe.com/SaveForWeb/1.0/\">",
            "<!ENTITY ns_sfw SYSTEM \"file:///etc/passwd\">",
        ),
        ILLUSTRATOR_SVG.replace(
            "<!ENTITY ns_sfw \"http://ns.adobe.com/SaveForWeb/1.0/\">",
            "<!ENTITY % ns_sfw \"x\">",
        ),
        ILLUSTRATOR_SVG.replace(
            "<!ENTITY ns_sfw \"http://ns.adobe.com/SaveForWeb/1.0/\">",
            "<!ENTITY ns_sfw \"&ns_ai;&ns_ai;\">",
        ),
        ILLUSTRATOR_SVG.replace("</switch>", &format!("<text>{refs}</text></switch>")),
    ] {
        let mut p = pptx_with_svg_type();
        p.push(part("ppt/media/image2.svg", &bad));
        assert!(
            matches!(audit_package(&zip_of(&p)), Err(OfficeError::XmlDtd(ref n)) if n == "ppt/media/image2.svg"),
            "{bad}"
        );
    }
    // Only SVG and XHTML media: not HTML, not a part that is XML by name.
    let mut p = with_override(pptx_parts(), "ppt/media/chunk.htm", "text/html");
    p.push(part("ppt/media/chunk.htm", ILLUSTRATOR_SVG));
    assert!(matches!(
        audit_package(&zip_of(&p)),
        Err(OfficeError::XmlDtd(ref n)) if n == "ppt/media/chunk.htm"
    ));
    let mut p = with_override(pptx_parts(), "ppt/media/image9.xml", "image/svg+xml");
    p.push(part("ppt/media/image9.xml", ILLUSTRATOR_SVG));
    assert!(matches!(
        audit_package(&zip_of(&p)),
        Err(OfficeError::XmlDtd(ref n)) if n == "ppt/media/image9.xml"
    ));
}

#[test]
fn a_bare_doctype_is_let_through_only_in_web_media() {
    let doctype_after_decl = |parts: Parts, name: &str, doctype: &str| -> Parts {
        edit(parts, name, |s| {
            s.replacen("?>", &format!("?>{doctype}"), 1)
        })
    };
    // The package's own parts, and OOXML parts.
    for (name, doctype) in [
        ("_rels/.rels", "<!DOCTYPE Relationships>"),
        ("word/_rels/document.xml.rels", "<!DOCTYPE Relationships>"),
        ("[Content_Types].xml", "<!DOCTYPE Types>"),
        ("word/document.xml", "<!DOCTYPE w:document>"),
        ("word/styles.xml", "<!doctype w:styles>"),
    ] {
        let parts = doctype_after_decl(docx_parts(false), name, doctype);
        assert!(
            matches!(audit_package(&zip_of(&parts)), Err(OfficeError::XmlDtd(ref p)) if p == name),
            "{name}"
        );
    }
    // VML.
    let mut parts = edit(docx_parts(false), "[Content_Types].xml", |s| {
        s.replace(
            "</Types>",
            "<Default Extension=\"vml\" ContentType=\"application/vnd.openxmlformats-officedocument.vmlDrawing\"/></Types>",
        )
    });
    parts.push(part(
        "word/drawings/vmlDrawing1.vml",
        "<!DOCTYPE xml><xml><v:shape><br></xml>",
    ));
    assert!(matches!(
        audit_package(&zip_of(&parts)),
        Err(OfficeError::XmlDtd(ref p)) if p == "word/drawings/vmlDrawing1.vml"
    ));
    // SVG and XHTML media keep theirs (HTML is covered above).
    let mut parts = with_override(
        pptx_with_svg_type(),
        "ppt/media/x.xhtml",
        "application/xhtml+xml",
    );
    parts.push(part(
        "ppt/media/image2.svg",
        "<!DOCTYPE svg>\n<svg xmlns=\"http://www.w3.org/2000/svg\"/>",
    ));
    parts.push(part(
        "ppt/media/x.xhtml",
        "<!DOCTYPE html>\n<html xmlns=\"http://www.w3.org/1999/xhtml\"><body/></html>",
    ));
    let audit = audit_package(&zip_of(&parts)).unwrap();
    assert!(audit.dtd_parts().next().is_none());
    // Unless the "media" is the package's own relationships part.
    let parts = doctype_after_decl(
        with_override(docx_parts(false), "_rels/.rels", "image/svg+xml"),
        "_rels/.rels",
        "<!DOCTYPE Relationships>",
    );
    assert!(matches!(
        audit_package(&zip_of(&parts)),
        Err(OfficeError::XmlDtd(ref p)) if p == "_rels/.rels"
    ));
}

#[test]
fn oversized_relationships_and_content_types_downgrade_instead_of_failing() {
    let limits = PackageLimits {
        max_xml_nodes: 600,
        ..PackageLimits::default()
    };
    // 200 external hyperlinks: 1,000 nodes in the document's relationships.
    let links: String = (0..200)
        .map(|i| format!("<Relationship Id=\"rIdL{i}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink\" Target=\"https://example.com/{i}\" TargetMode=\"External\"/>"))
        .collect();
    let parts = edit(docx_parts(false), "word/_rels/document.xml.rels", |s| {
        s.replace("</Relationships>", &format!("{links}</Relationships>"))
    });
    let b = zip_of(&parts);
    assert_eq!(
        audit_package(&b).unwrap().recommended_tier,
        RecommendedTier::InstantSafe
    );
    let audit = audit_package_with_limits(&b, &limits).unwrap();
    assert_eq!(audit.kind, OfficeKind::Docx);
    assert_eq!(
        audit.oversized_xml_parts,
        vec!["word/_rels/document.xml.rels".to_string()]
    );
    assert_eq!(audit.recommended_tier, RecommendedTier::CollaboraPreferred);
    // Still scanned in full.
    assert_eq!(audit.external_relationships.len(), 200);
    assert!(!audit.external_relationships_truncated);
    assert_eq!(
        audit.external_relationships[199].target,
        "https://example.com/199"
    );

    // 300 overrides: 900 nodes in the content types.
    let overrides: String = (0..300)
        .map(|i| format!("<Override PartName=\"/x/p{i}.xml\" ContentType=\"application/xml\"/>"))
        .collect();
    let parts = edit(docx_parts(false), "[Content_Types].xml", |s| {
        s.replace("</Types>", &format!("{overrides}</Types>"))
    });
    let audit = audit_package_with_limits(&zip_of(&parts), &limits).unwrap();
    assert_eq!(audit.kind, OfficeKind::Docx);
    assert_eq!(
        audit.content_type.as_deref(),
        Some("application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml")
    );
    assert_eq!(
        audit.oversized_xml_parts,
        vec!["[Content_Types].xml".to_string()]
    );
    assert_eq!(audit.recommended_tier, RecommendedTier::CollaboraPreferred);
}

#[test]
fn oversized_parts_nothing_here_reads_do_not_lower_the_tier() {
    let limits = PackageLimits {
        max_xml_nodes: 600,
        ..PackageLimits::default()
    };
    let rects: String = (0..400).map(|_| "<rect width=\"1\"/>").collect();
    let items: String = (0..400).map(|i| format!("<i n=\"{i}\"/>")).collect();
    let mut parts = pptx_with_svg_type();
    parts.push(part(
        "ppt/media/image2.svg",
        &format!("<svg xmlns=\"http://www.w3.org/2000/svg\">{rects}</svg>"),
    ));
    parts.push(part(
        "customXml/item1.xml",
        &format!("<data>{items}</data>"),
    ));
    let b = zip_of(&parts);
    let baseline = audit_package_with_limits(&zip_of(&pptx_with_svg_type()), &limits).unwrap();
    assert!(baseline.oversized_xml_parts.is_empty());
    let audit = audit_package_with_limits(&b, &limits).unwrap();
    // Listed, but the deck is as editable as before.
    assert_eq!(
        audit.oversized_xml_parts,
        vec![
            "ppt/media/image2.svg".to_string(),
            "customXml/item1.xml".to_string()
        ]
    );
    assert_eq!(audit.recommended_tier, baseline.recommended_tier);
    let out = apply_patches_with_limits(&b, &[slide_edit()], &limits).unwrap();
    assert_eq!(
        raw_entry(&out.bytes, "ppt/media/image2.svg"),
        raw_entry(&b, "ppt/media/image2.svg")
    );

    // A part named `.xml` counts as read whatever its content type says.
    let mut parts = with_override(pptx_parts(), "ppt/media/big.xml", "image/svg+xml");
    parts.push(part(
        "ppt/media/big.xml",
        &format!("<svg xmlns=\"http://www.w3.org/2000/svg\">{rects}</svg>"),
    ));
    let audit = audit_package_with_limits(&zip_of(&parts), &limits).unwrap();
    assert_eq!(
        audit.oversized_xml_parts,
        vec!["ppt/media/big.xml".to_string()]
    );
    assert_eq!(audit.recommended_tier, RecommendedTier::CollaboraPreferred);
}

fn docx_with_alt_chunk(html: &str) -> Parts {
    let parts = with_override(docx_parts(false), "word/afchunk1.htm", "text/html");
    let parts = edit(parts, "word/_rels/document.xml.rels", |s| {
        s.replace(
            "</Relationships>",
            "<Relationship Id=\"rId9\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/aFChunk\" Target=\"afchunk1.htm\"/></Relationships>",
        )
    });
    let mut parts = edit(parts, "word/document.xml", |s| {
        s.replace("<w:sectPr>", "<w:altChunk r:id=\"rId9\"/><w:sectPr>")
    });
    parts.push(part("word/afchunk1.htm", html));
    parts
}

#[test]
fn alt_chunks_are_surfaced_in_audit_inspect_and_diff() {
    let b = zip_of(&docx_with_alt_chunk(
        "<html><body><p>Merged</p></body></html>",
    ));
    let audit = audit_package(&b).unwrap();
    assert!(audit.complex_features.contains(&ComplexFeature::AltChunk));
    assert_eq!(audit.recommended_tier, RecommendedTier::CollaboraPreferred);

    let d = inspect_docx(&b).unwrap();
    assert_eq!(
        d.alt_chunks,
        vec![AltChunk {
            rel_id: "rId9".into(),
            part: Some("word/afchunk1.htm".into()),
            content_type: Some("text/html".into()),
        }]
    );
    // Not a block: indices are unchanged.
    assert_eq!(
        d.blocks.len(),
        inspect_docx(&docx(false)).unwrap().blocks.len()
    );

    // The chunk's content changes: the diff names it.
    let after = zip_of(&docx_with_alt_chunk(
        "<html><body><p>Edited</p></body></html>",
    ));
    let cs = diff_packages(&b, &after).unwrap();
    assert_eq!(
        cs.changes,
        vec![OfficeChange::AltChunkChanged {
            part: "word/afchunk1.htm".into()
        }]
    );
    assert_eq!(cs.stats.alt_chunks_changed, 1);
    assert_eq!(cs.summary, "1 merged chunk changed");
    assert!(diff_packages(&b, &b).unwrap().changes.is_empty());

    // The chunk part's bytes stay the same, but the document stops (or
    // starts twice) referring to it: still named, once.
    let same_html = "<html><body><p>Merged</p></body></html>";
    let removed = zip_of(&edit(
        docx_with_alt_chunk(same_html),
        "word/document.xml",
        |s| s.replace("<w:altChunk r:id=\"rId9\"/>", ""),
    ));
    let doubled = zip_of(&edit(
        docx_with_alt_chunk(same_html),
        "word/document.xml",
        |s| {
            s.replace(
                "<w:altChunk r:id=\"rId9\"/>",
                "<w:altChunk r:id=\"rId9\"/><w:altChunk r:id=\"rId9\"/>",
            )
        },
    ));
    for (before, after) in [(&b, &removed), (&removed, &b), (&b, &doubled)] {
        let cs = diff_packages(before, after).unwrap();
        assert_eq!(
            cs.changes,
            vec![OfficeChange::AltChunkChanged {
                part: "word/afchunk1.htm".into()
            }]
        );
        assert_eq!(cs.stats.alt_chunks_changed, 1);
    }

    // Either the element or the relationship alone is enough for the audit.
    let rel_only = edit(docx_with_alt_chunk("<p/>"), "word/document.xml", |s| {
        s.replace("<w:altChunk r:id=\"rId9\"/>", "")
    });
    let element_only = edit(
        docx_with_alt_chunk("<p/>"),
        "word/_rels/document.xml.rels",
        |s| s.replace("/aFChunk", "/image"),
    );
    for parts in [rel_only, element_only] {
        let audit = audit_package(&zip_of(&parts)).unwrap();
        assert!(audit.complex_features.contains(&ComplexFeature::AltChunk));
        assert_eq!(audit.recommended_tier, RecommendedTier::CollaboraPreferred);
    }
    // A plain document has none.
    let plain = audit_package(&docx(false)).unwrap();
    assert!(!plain.complex_features.contains(&ComplexFeature::AltChunk));
    assert!(inspect_docx(&docx(false)).unwrap().alt_chunks.is_empty());
}

// -- DL-1A3 fix round ---------------------------------------------------------

fn with_decl_encoding(parts: Parts, name: &str, enc: &str) -> Parts {
    edit(parts, name, |s| {
        s.replacen("encoding=\"UTF-8\"", &format!("encoding=\"{enc}\""), 1)
    })
}

#[test]
fn declared_encodings_cannot_hide_a_dtd() {
    // Review 1 probe 1: a UTF-7 main document whose comment, read as
    // UTF-7, holds a DOCTYPE with an external entity.
    let parts = edit(
        with_decl_encoding(docx_parts(false), "word/document.xml", "UTF-7"),
        "word/document.xml",
        |s| {
            s.replacen(
                "?>",
                "?><!-- +AC0-+AC0-+AD4-+ADw-!DOCTYPE w:document +AFs-+ADw-!ENTITY x SYSTEM +ACI-file:///etc/passwd+ACI-+AD4-+AF0-+AD4-+ADw-!+AC0-+AC0- -->",
                1,
            )
            .replace("Closing line", "+ACY-x+ADs-")
        },
    );
    assert!(matches!(
        audit_package(&zip_of(&parts)),
        Err(OfficeError::MalformedXml { ref part, ref reason }) if part == "word/document.xml" && reason.contains("UTF-7")
    ));
    // Review 1 probe 2: a UTF-7 Illustrator subset whose literal value,
    // read as UTF-7, closes the entity and declares an external one.
    let smuggled = ILLUSTRATOR_SVG.replace("encoding=\"utf-8\"", "encoding=\"UTF-7\"").replace(
        "http://ns.adobe.com/AdobeIllustrator/10.0/",
        "http://ns.adobe.com/AdobeIllustrator/10.0/+ACIAPgA8ACE-ENTITY x SYSTEM +ACI-file:///etc/passwd",
    );
    let mut p = pptx_with_svg_type();
    p.push(part("ppt/media/image2.svg", &smuggled));
    assert!(matches!(
        audit_package(&zip_of(&p)),
        Err(OfficeError::MalformedXml { ref part, .. }) if part == "ppt/media/image2.svg"
    ));
    // Every other kind of part, parsed here or not.
    let mut vml = edit(docx_parts(false), "[Content_Types].xml", |s| {
        s.replace(
            "</Types>",
            "<Default Extension=\"vml\" ContentType=\"application/vnd.openxmlformats-officedocument.vmlDrawing\"/></Types>",
        )
    });
    vml.push(part(
        "word/drawings/vmlDrawing1.vml",
        "<?xml version=\"1.0\" encoding=\"UTF-7\"?><xml><v:shape><br></xml>",
    ));
    let mut html = with_override(docx_parts(false), "word/afchunk1.htm", "text/html");
    html.push(part(
        "word/afchunk1.htm",
        "<?xml version=\"1.0\" encoding=\"utf-7\"?><html><body>x</body></html>",
    ));
    let mut blob = docx_parts(false);
    blob.push(part(
        "word/blob.dat",
        "<?xml version=\"1.0\" encoding=\"UTF-7\"?><x/>",
    ));
    for (parts, name) in [
        (
            with_decl_encoding(docx_parts(false), "_rels/.rels", "UTF-7"),
            "_rels/.rels",
        ),
        (
            with_decl_encoding(docx_parts(false), "[Content_Types].xml", "UTF-7"),
            "[Content_Types].xml",
        ),
        (
            with_decl_encoding(docx_parts(false), "word/styles.xml", "ISO-8859-1"),
            "word/styles.xml",
        ),
        (vml, "word/drawings/vmlDrawing1.vml"),
        (html, "word/afchunk1.htm"),
        (blob, "word/blob.dat"),
    ] {
        assert!(
            matches!(audit_package(&zip_of(&parts)), Err(OfficeError::MalformedXml { ref part, .. }) if part == name),
            "{name}"
        );
    }
}

#[test]
fn utf8_and_utf16_declarations_still_pass() {
    let baseline = inspect_docx(&docx(false)).unwrap();
    let doc_text = |parts: &Parts| -> String {
        String::from_utf8(
            parts
                .iter()
                .find(|(n, _)| n == "word/document.xml")
                .unwrap()
                .1
                .clone(),
        )
        .unwrap()
    };
    // (Every fixture already declares `UTF-8`.)
    for enc in ["utf-8", "Utf-8", "us-ascii", "US-ASCII"] {
        let b = zip_of(&with_decl_encoding(
            docx_parts(false),
            "word/document.xml",
            enc,
        ));
        assert_eq!(audit_package(&b).unwrap().kind, OfficeKind::Docx, "{enc}");
        assert_eq!(inspect_docx(&b).unwrap().blocks, baseline.blocks, "{enc}");
    }
    for (enc, le) in [
        ("UTF-16", true),
        ("UTF-16LE", true),
        ("UTF-16", false),
        ("UTF-16BE", false),
    ] {
        let parts = with_decl_encoding(docx_parts(false), "word/document.xml", enc);
        let text = doc_text(&parts);
        let bytes: Vec<u8> = if le {
            utf16le(&text, true)
        } else {
            let mut v = vec![0xFE, 0xFF];
            v.extend(text.encode_utf16().flat_map(u16::to_be_bytes));
            v
        };
        let parts: Parts = parts
            .into_iter()
            .map(|(n, d)| {
                if n == "word/document.xml" {
                    (n, bytes.clone())
                } else {
                    (n, d)
                }
            })
            .collect();
        let b = zip_of(&parts);
        assert_eq!(
            audit_package(&b).unwrap().kind,
            OfficeKind::Docx,
            "{enc} le={le}"
        );
        assert_eq!(
            inspect_docx(&b).unwrap().blocks,
            baseline.blocks,
            "{enc} le={le}"
        );
    }
    // SVG and HTML may declare a single-byte ASCII superset.
    let mut p = pptx_with_svg_type();
    p.push(part(
        "ppt/media/image2.svg",
        &ILLUSTRATOR_SVG.replace("encoding=\"utf-8\"", "encoding=\"ISO-8859-1\""),
    ));
    p.push(part(
        "ppt/media/image3.svg",
        "<?xml version=\"1.0\" encoding=\"windows-1252\"?><svg xmlns=\"http://www.w3.org/2000/svg\"/>",
    ));
    let audit = audit_package(&zip_of(&p)).unwrap();
    assert_eq!(
        audit.internal_dtd_parts,
        vec!["ppt/media/image2.svg".to_string()]
    );
}

#[test]
fn an_oversized_package_relationships_part_still_names_the_main_part() {
    let limits = PackageLimits {
        max_xml_nodes: 600,
        ..PackageLimits::default()
    };
    let links: String = (0..200)
        .map(|i| format!("<Relationship Id=\"rIdL{i}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink\" Target=\"https://example.com/{i}\" TargetMode=\"External\"/>"))
        .collect();
    let parts = edit(docx_parts(false), "_rels/.rels", |s| {
        s.replace("</Relationships>", &format!("{links}</Relationships>"))
    });
    let audit = audit_package_with_limits(&zip_of(&parts), &limits).unwrap();
    assert_eq!(audit.oversized_xml_parts, vec!["_rels/.rels".to_string()]);
    assert_eq!(audit.kind, OfficeKind::Docx);
    assert_eq!(audit.main_part.as_deref(), Some("word/document.xml"));
    assert_eq!(audit.recommended_tier, RecommendedTier::CollaboraPreferred);
    assert_eq!(audit.external_relationships.len(), 200);
    assert!(audit
        .external_relationships
        .iter()
        .all(|r| r.source_part.is_empty()));
}
