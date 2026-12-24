//! Track 4F: pictures inserted into slides (`pptx_insert_image`) and
//! documents (`docx_insert_image`) from base64 PNG, JPEG and GIF.

mod common;

use std::io::{Cursor, Read};

use common::*;
use pill_office::pptx::ShapeKind;
use pill_office::{
    apply_patches, blank_docx, blank_pptx, inspect_capabilities, inspect_docx, inspect_pptx,
    render_copy, target_hash, OfficePatch, PatchError, Target,
};
use serde_json::{json, Value};

/// Real, decodable images (made by a stdlib-only generator): PNG 3 × 2
/// RGB, GIF89a 3 × 2, baseline grayscale JPEG 16 × 8.
const PNG_3X2: &str = "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAHUlEQVR4nGNgYDgRwHBiAcMJBoaKEwEVJxZUnAAAQiwH+SggQlEAAAAASUVORK5CYII=";
const GIF_3X2: &str = "R0lGODlhAwACAIEAAP8AAAAA/////wAAACwAAAAAAwACAAACBQRDcQRTADs=";
const JPEG_16X8: &str = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAALCAAIABABAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AD//Z";

const PX: i64 = 9_525;

fn ops(v: Value) -> Vec<OfficePatch> {
    serde_json::from_value(v).unwrap()
}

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

fn part_bytes(zip: &[u8], name: &str) -> Vec<u8> {
    parts_of(zip)
        .into_iter()
        .find(|(n, _)| n == name)
        .unwrap_or_else(|| panic!("no part {name}"))
        .1
}

fn b64(bytes: &[u8]) -> String {
    const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut s = String::new();
    for c in bytes.chunks(3) {
        let n = (u32::from(c[0]) << 16)
            | (u32::from(*c.get(1).unwrap_or(&0)) << 8)
            | u32::from(*c.get(2).unwrap_or(&0));
        for k in 0..4 {
            if k <= c.len() {
                s.push(A[((n >> (18 - 6 * k)) & 63) as usize] as char);
            } else {
                s.push('=');
            }
        }
    }
    s
}

fn unb64(s: &str) -> Vec<u8> {
    const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = Vec::new();
    let v: Vec<u32> = s
        .bytes()
        .filter(|b| *b != b'=')
        .map(|b| A.iter().position(|a| *a == b).unwrap() as u32)
        .collect();
    for c in v.chunks(4) {
        let n = c
            .iter()
            .enumerate()
            .fold(0u32, |n, (k, x)| n | (x << (18 - 6 * k)));
        for k in 0..c.len() - 1 {
            out.push((n >> (16 - 8 * k)) as u8);
        }
    }
    out
}

fn refusal(err: PatchError) -> (&'static str, String) {
    match err {
        PatchError::Unsupported { reason, .. } => ("unsupported", reason),
        PatchError::PreconditionFailed { reason, .. } => ("precondition", reason),
        PatchError::InvalidPatch { reason, .. } => ("invalid", reason),
        other => panic!("expected a refusal, got {other:?}"),
    }
}

fn pic(data: &str, extra: Value) -> Value {
    let mut o = json!({ "op": "pptx_insert_image", "slide_index": 0, "data_base64": data, "x": 914400, "y": 457200 });
    for (k, v) in extra.as_object().unwrap() {
        o[k] = v.clone();
    }
    o
}

fn doc_pic(data: &str, extra: Value) -> Value {
    let mut o = json!({ "op": "docx_insert_image", "data_base64": data });
    for (k, v) in extra.as_object().unwrap() {
        o[k] = v.clone();
    }
    o
}

/// A PNG header claiming `w` × `h` (the rest of it is not read).
fn png_header(w: u32, h: u32) -> Vec<u8> {
    let mut b = b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR".to_vec();
    b.extend_from_slice(&w.to_be_bytes());
    b.extend_from_slice(&h.to_be_bytes());
    b.extend_from_slice(&[8, 2, 0, 0, 0, 0, 0, 0, 0]);
    b
}

fn last_shape(bytes: &[u8], slide: usize) -> pill_office::pptx::ShapeSummary {
    inspect_pptx(bytes).unwrap().slides[slide]
        .shapes
        .last()
        .cloned()
        .unwrap()
}

// -- pptx --------------------------------------------------------------------

#[test]
fn slides_take_png_jpeg_and_gif_pictures() {
    let before = pptx();
    let shapes_before = inspect_pptx(&before).unwrap().slides[0].shapes.len();
    let out = apply_patches(
        &before,
        &ops(json!([
            pic(
                PNG_3X2,
                json!({ "name": "Chart \"Q3\"", "alt_text": "Revenue <up> & right" })
            ),
            pic(JPEG_16X8, json!({ "x": 0, "y": 0 })),
            pic(GIF_3X2, json!({ "x": -100, "y": 5 })),
        ])),
    )
    .unwrap();
    assert!(out.preservation.ok);
    // The fixture already holds ppt/media/image1.png: the new ones follow.
    let mut added = out.added_parts.clone();
    added.sort();
    assert_eq!(
        added,
        vec![
            "ppt/media/image2.png",
            "ppt/media/image3.jpg",
            "ppt/media/image4.gif"
        ]
    );
    assert_eq!(
        part_bytes(&out.bytes, "ppt/media/image2.png"),
        unb64(PNG_3X2)
    );
    assert_eq!(
        part_bytes(&out.bytes, "ppt/media/image3.jpg"),
        unb64(JPEG_16X8)
    );
    assert_eq!(
        part_bytes(&out.bytes, "ppt/media/image4.gif"),
        unb64(GIF_3X2)
    );
    // png has a default already; jpg and gif get one.
    let ct = entry_text(&out.bytes, "[Content_Types].xml");
    assert_eq!(ct.matches(r#"Extension="png""#).count(), 1, "{ct}");
    assert!(
        ct.contains(r#"<Default Extension="jpg" ContentType="image/jpeg"/>"#),
        "{ct}"
    );
    assert!(
        ct.contains(r#"<Default Extension="gif" ContentType="image/gif"/>"#),
        "{ct}"
    );
    let rels = entry_text(&out.bytes, "ppt/slides/_rels/slide1.xml.rels");
    for m in ["image2.png", "image3.jpg", "image4.gif"] {
        assert!(
            rels.contains(&format!(r#"Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/{m}""#)),
            "{rels}"
        );
    }
    // Three pictures on top of the stack, at their natural 96 DPI sizes,
    // with fresh, distinct ids.
    let deck = inspect_pptx(&out.bytes).unwrap();
    let shapes = &deck.slides[0].shapes;
    assert_eq!(shapes.len(), shapes_before + 3);
    let new = &shapes[shapes_before..];
    assert!(new.iter().all(|s| s.kind == ShapeKind::Picture));
    let b = |k: usize| new[k].bounds.map(|b| (b.x, b.y, b.cx, b.cy));
    assert_eq!(b(0), Some((914400, 457200, 3 * PX, 2 * PX)));
    assert_eq!(b(1), Some((0, 0, 16 * PX, 8 * PX)));
    assert_eq!(b(2), Some((-100, 5, 3 * PX, 2 * PX)));
    let ids: Vec<u32> = new.iter().map(|s| s.shape_id.unwrap()).collect();
    let all: std::collections::BTreeSet<u32> = shapes.iter().filter_map(|s| s.shape_id).collect();
    assert_eq!(all.len(), shapes.len());
    assert_eq!(ids[1], ids[0] + 1);
    assert_eq!(new[0].name.as_deref(), Some("Chart \"Q3\""));
    assert_eq!(new[1].name, Some(format!("Picture {}", ids[1] - 1)));
    let slide = entry_text(&out.bytes, "ppt/slides/slide1.xml");
    assert!(
        slide.contains(r#"name="Chart &quot;Q3&quot;" descr="Revenue &lt;up&gt; &amp; right"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr>"#),
        "{slide}"
    );
    assert!(slide.contains(r#"<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="914400" y="457200"/><a:ext cx="28575" cy="19050"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>"#), "{slide}");
    // An empty alt text writes no descr.
    let o = apply_patches(
        &before,
        &ops(json!([pic(PNG_3X2, json!({ "alt_text": "" }))])),
    )
    .unwrap();
    assert!(!entry_text(&o.bytes, "ppt/slides/slide1.xml").contains("descr="));
    // The capability map calls them editable pictures.
    let caps = inspect_capabilities(&out.bytes).unwrap();
    assert!(caps.operations.iter().any(|o| o == "pptx_insert_image"));
    let f = caps
        .features
        .iter()
        .find(|f| f.feature == "pictures")
        .unwrap();
    assert_eq!(serde_json::to_value(f.level).unwrap(), json!("editable"));
}

#[test]
fn slide_picture_sizes_keep_proportions() {
    let before = blank_pptx();
    let size = |extra: Value| {
        let out = apply_patches(&before, &ops(json!([pic(JPEG_16X8, extra)]))).unwrap();
        let b = last_shape(&out.bytes, 0).bounds.unwrap();
        (b.cx, b.cy)
    };
    assert_eq!(size(json!({ "cx": 1000, "cy": 7 })), (1000, 7));
    assert_eq!(size(json!({ "cx": 1600 })), (1600, 800));
    assert_eq!(size(json!({ "cy": 801 })), (1602, 801));
    assert_eq!(size(json!({ "cx": 1 })), (1, 1));
    assert_eq!(size(json!({})), (16 * PX, 8 * PX));
    // A huge image's natural size is fitted to 7.5 × 5 in.
    let wide = b64(&png_header(16_000, 400));
    let out = apply_patches(&before, &ops(json!([pic(&wide, json!({}))]))).unwrap();
    let b = last_shape(&out.bytes, 0).bounds.unwrap();
    assert_eq!((b.cx, b.cy), (6_858_000, 171_450));
    let tall = b64(&png_header(400, 16_000));
    let out = apply_patches(&before, &ops(json!([pic(&tall, json!({}))]))).unwrap();
    let b = last_shape(&out.bytes, 0).bounds.unwrap();
    assert_eq!((b.cx, b.cy), (114_300, 4_572_000));
}

#[test]
fn media_names_never_reuse_a_stem() {
    // image1.png exists; image2.jpg also, under another extension; a
    // removed stem is not reused either.
    let parts = edit(parts_of(&pptx()), "[Content_Types].xml", |s| {
        s.replace(
            "</Types>",
            r#"<Default Extension="jpg" ContentType="image/jpeg"/></Types>"#,
        )
    })
    .into_iter()
    .chain([("ppt/media/image2.JPG".to_string(), unb64(JPEG_16X8))])
    .collect::<Vec<_>>();
    let before = zip_of(&parts);
    let out = apply_patches(
        &before,
        &ops(json!([
            pic(PNG_3X2, json!({})),
            pic(PNG_3X2, json!({})),
            pic(GIF_3X2, json!({}))
        ])),
    )
    .unwrap();
    let mut added = out.added_parts.clone();
    added.sort();
    assert_eq!(
        added,
        vec![
            "ppt/media/image3.png",
            "ppt/media/image4.png",
            "ppt/media/image5.gif"
        ]
    );
    // Picture ids stay distinct across the batch.
    let shapes = inspect_pptx(&out.bytes).unwrap().slides[0].shapes.clone();
    let ids: std::collections::BTreeSet<u32> = shapes.iter().filter_map(|s| s.shape_id).collect();
    assert_eq!(ids.len(), shapes.len());
    // A later batch goes on counting.
    let again = apply_patches(&out.bytes, &ops(json!([pic(PNG_3X2, json!({}))]))).unwrap();
    assert_eq!(again.added_parts, vec!["ppt/media/image6.png"]);
}

#[test]
fn a_conflicting_default_gets_an_override_instead() {
    let parts = edit(parts_of(&pptx()), "[Content_Types].xml", |s| {
        s.replace(
            "</Types>",
            r#"<Default Extension="GIF" ContentType="application/octet-stream"/></Types>"#,
        )
    });
    let out = apply_patches(&zip_of(&parts), &ops(json!([pic(GIF_3X2, json!({}))]))).unwrap();
    let ct = entry_text(&out.bytes, "[Content_Types].xml");
    assert!(
        ct.contains(r#"<Default Extension="GIF" ContentType="application/octet-stream"/>"#),
        "{ct}"
    );
    assert!(
        ct.contains(r#"<Override PartName="/ppt/media/image2.gif" ContentType="image/gif"/>"#),
        "{ct}"
    );
    // A matching default, in another case, is left as it is.
    let parts = edit(parts_of(&pptx()), "[Content_Types].xml", |s| {
        s.replace(
            "</Types>",
            r#"<Default Extension="JPG" ContentType="Image/JPEG"/></Types>"#,
        )
    });
    let before = zip_of(&parts);
    let out = apply_patches(&before, &ops(json!([pic(JPEG_16X8, json!({}))]))).unwrap();
    assert_eq!(
        entry_text(&out.bytes, "[Content_Types].xml"),
        entry_text(&before, "[Content_Types].xml")
    );
}

#[test]
fn slides_without_a_or_r_prefixes_and_strict_slides() {
    // A slide that binds neither `a` nor `r`: the picture declares them.
    let parts = edit(parts_of(&blank_pptx()), "ppt/slides/slide1.xml", |s| {
        s.replace(
            r#" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main""#,
            "",
        )
        .replace(
            r#" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships""#,
            "",
        )
    });
    let out = apply_patches(&zip_of(&parts), &ops(json!([pic(PNG_3X2, json!({}))]))).unwrap();
    let slide = entry_text(&out.bytes, "ppt/slides/slide1.xml");
    assert!(slide.contains(r#"<p:pic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">"#), "{slide}");
    assert_eq!(last_shape(&out.bytes, 0).kind, ShapeKind::Picture);
    // A strict slide: the strict namespaces it binds are used.
    let parts = edit(parts_of(&blank_pptx()), "ppt/slides/slide1.xml", |s| {
        s.replace(
            "http://schemas.openxmlformats.org/presentationml/2006/main",
            "http://purl.oclc.org/ooxml/presentationml/main",
        )
        .replace(
            "http://schemas.openxmlformats.org/drawingml/2006/main",
            "http://purl.oclc.org/ooxml/drawingml/main",
        )
        .replace(
            "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
            "http://purl.oclc.org/ooxml/officeDocument/relationships",
        )
    });
    let out = apply_patches(&zip_of(&parts), &ops(json!([pic(PNG_3X2, json!({}))]))).unwrap();
    let slide = entry_text(&out.bytes, "ppt/slides/slide1.xml");
    assert!(slide.contains("<p:pic><p:nvPicPr>"), "{slide}");
    assert!(slide.contains(r#"<a:blip r:embed="#), "{slide}");
}

#[test]
fn slide_hashes_and_ids_guard_the_insert() {
    let before = pptx();
    let hash = target_hash(&before, &Target::Slide { slide_index: 0 }).unwrap();
    apply_patches(
        &before,
        &ops(json!([pic(
            PNG_3X2,
            json!({ "expected_hash": hash, "slide_id": 256 })
        )])),
    )
    .unwrap();
    let (kind, why) = refusal(
        apply_patches(
            &before,
            &ops(json!([pic(
                PNG_3X2,
                json!({ "expected_hash": "0".repeat(64) })
            )])),
        )
        .unwrap_err(),
    );
    assert_eq!(kind, "precondition");
    assert!(why.starts_with("stale target:"), "{why}");
    assert_eq!(
        refusal(
            apply_patches(
                &before,
                &ops(json!([pic(PNG_3X2, json!({ "slide_id": 999 }))]))
            )
            .unwrap_err()
        )
        .0,
        "precondition"
    );
    assert_eq!(
        refusal(
            apply_patches(
                &before,
                &ops(json!([pic(PNG_3X2, json!({ "slide_index": 9 }))]))
            )
            .unwrap_err()
        )
        .0,
        "precondition"
    );
}

#[test]
fn inserted_pictures_move_reorder_copy_delete_and_travel_with_slides() {
    let before = blank_pptx();
    let out = apply_patches(&before, &ops(json!([pic(PNG_3X2, json!({}))]))).unwrap();
    let id = last_shape(&out.bytes, 0).shape_id.unwrap();
    let shape = json!({ "id": id });
    let out = apply_patches(
        &out.bytes,
        &ops(json!([
            { "op": "pptx_set_shape_transform", "slide_index": 0, "shape": shape, "x": 10, "y": 20, "cx": 3000, "cy": 2000 },
            { "op": "pptx_reorder_shape", "slide_index": 0, "shape": shape, "order": "back" },
            { "op": "pptx_duplicate_shape", "slide_index": 0, "shape": shape, "dy_emu": 100 },
            { "op": "pptx_duplicate_slide", "slide_index": 0 },
        ])),
    )
    .unwrap();
    let deck = inspect_pptx(&out.bytes).unwrap();
    for s in &deck.slides {
        let pics: Vec<_> = s
            .shapes
            .iter()
            .filter(|s| s.kind == ShapeKind::Picture)
            .collect();
        assert_eq!(pics.len(), 2);
        let b = pics[0].bounds.unwrap();
        assert_eq!((b.x, b.y, b.cx, b.cy), (10, 20, 3000, 2000));
        assert_eq!(s.shapes[0].kind, ShapeKind::Picture, "sent to the back");
    }
    // The duplicated slide relates to the same picture.
    let rels = entry_text(&out.bytes, "ppt/slides/_rels/slide2.xml.rels");
    assert!(rels.contains("../media/image1.png"), "{rels}");
    let out = apply_patches(
        &out.bytes,
        &ops(json!([{ "op": "pptx_delete_shape", "slide_index": 0, "shape": shape }])),
    )
    .unwrap();
    let pics = inspect_pptx(&out.bytes).unwrap().slides[0]
        .shapes
        .iter()
        .filter(|s| s.kind == ShapeKind::Picture)
        .count();
    assert_eq!(pics, 1);
    // The draw copy reads it.
    render_copy(&out.bytes).unwrap();
}

// -- docx --------------------------------------------------------------------

#[test]
fn documents_take_png_jpeg_and_gif_pictures() {
    let before = docx(false);
    let blocks_before = inspect_docx(&before).unwrap().blocks.len();
    let out = apply_patches(
        &before,
        &ops(json!([
            doc_pic(
                PNG_3X2,
                json!({ "after_block": 1, "name": "Logo", "alt_text": "Pill & co" })
            ),
            doc_pic(JPEG_16X8, json!({})),
            doc_pic(GIF_3X2, json!({ "after_block": 2, "width_emu": 952500 })),
        ])),
    )
    .unwrap();
    assert!(out.preservation.ok);
    let mut added = out.added_parts.clone();
    added.sort();
    // The fixture holds word/media/image1.png.
    assert_eq!(
        added,
        vec![
            "word/media/image2.png",
            "word/media/image3.jpg",
            "word/media/image4.gif"
        ]
    );
    assert_eq!(
        part_bytes(&out.bytes, "word/media/image3.jpg"),
        unb64(JPEG_16X8)
    );
    let summary = inspect_docx(&out.bytes).unwrap();
    assert_eq!(summary.blocks.len(), blocks_before + 3);
    // Block 0 is the JPEG (at the start); the first heading follows.
    assert_eq!(summary.blocks[0].text, "");
    assert_eq!(summary.blocks[1].text, "Quarterly Plan");
    let doc = entry_text(&out.bytes, "word/document.xml");
    let rels = entry_text(&out.bytes, "word/_rels/document.xml.rels");
    for m in ["image2.png", "image3.jpg", "image4.gif"] {
        assert!(
            rels.contains(&format!(r#"/image" Target="media/{m}""#)),
            "{rels}"
        );
    }
    assert!(
        doc.contains(&format!(r#"<wp:extent cx="{}" cy="{}"/>"#, 3 * PX, 2 * PX)),
        "{doc}"
    );
    assert!(
        doc.contains(&format!(r#"<wp:extent cx="{}" cy="{}"/>"#, 16 * PX, 8 * PX)),
        "{doc}"
    );
    assert!(
        doc.contains(r#"<wp:extent cx="952500" cy="635000"/>"#),
        "{doc}"
    );
    assert!(
        doc.contains(r#"name="Logo" descr="Pill &amp; co"/>"#),
        "{doc}"
    );
    // Drawing ids are distinct, in docPr and cNvPr alike.
    let ids: Vec<&str> = doc
        .split(" id=\"")
        .skip(1)
        .filter_map(|s| s.split('"').next())
        .collect();
    let pr: Vec<&str> = doc
        .match_indices("<wp:docPr id=\"")
        .chain(doc.match_indices("<pic:cNvPr id=\""))
        .map(|(at, m)| doc[at + m.len()..].split('"').next().unwrap())
        .collect();
    assert_eq!(pr.len(), 6);
    let unique: std::collections::BTreeSet<&str> = pr.iter().copied().collect();
    assert_eq!(unique.len(), 6, "{pr:?} of {ids:?}");
    let ct = entry_text(&out.bytes, "[Content_Types].xml");
    assert!(
        ct.contains(r#"<Default Extension="jpg" ContentType="image/jpeg"/>"#),
        "{ct}"
    );
    assert!(inspect_capabilities(&out.bytes)
        .unwrap()
        .operations
        .iter()
        .any(|o| o == "docx_insert_image"));
}

#[test]
fn document_pictures_fit_the_text_width() {
    // Blank A4: 11906 − 2 × 1440 twips of text.
    let width = (11_906 - 2 * 1_440) * 635;
    let wide = b64(&png_header(16_000, 400));
    let out = apply_patches(
        &blank_docx(),
        &ops(json!([doc_pic(&wide, json!({ "after_block": 0 }))])),
    )
    .unwrap();
    let doc = entry_text(&out.bytes, "word/document.xml");
    let cy = (400 * PX * width + 16_000 * PX / 2) / (16_000 * PX);
    assert!(
        doc.contains(&format!(r#"<wp:extent cx="{width}" cy="{cy}"/>"#)),
        "{doc}"
    );
    let tall = b64(&png_header(400, 16_000));
    let out = apply_patches(&blank_docx(), &ops(json!([doc_pic(&tall, json!({}))]))).unwrap();
    let doc = entry_text(&out.bytes, "word/document.xml");
    assert!(
        doc.contains(r#"<wp:extent cx="205740" cy="8229600"/>"#),
        "{doc}"
    );
    // Height alone keeps proportions.
    let out = apply_patches(
        &blank_docx(),
        &ops(json!([doc_pic(JPEG_16X8, json!({ "height_emu": 500 }))])),
    )
    .unwrap();
    assert!(
        entry_text(&out.bytes, "word/document.xml").contains(r#"<wp:extent cx="1000" cy="500"/>"#)
    );
}

#[test]
fn a_blank_document_gets_self_contained_drawing_markup() {
    let before = blank_docx();
    let out = apply_patches(
        &before,
        &ops(json!([doc_pic(PNG_3X2, json!({ "after_block": 0 }))])),
    )
    .unwrap();
    let doc = entry_text(&out.bytes, "word/document.xml");
    assert!(doc.contains(r#"<wp:inline distT="0" distB="0" distL="0" distR="0" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">"#), "{doc}");
    assert!(
        doc.contains(r#"<wp:docPr id="1" name="Picture 1"/>"#),
        "{doc}"
    );
    assert!(
        doc.contains(r#"<pic:cNvPr id="2" name="Picture 1"/>"#),
        "{doc}"
    );
    assert!(doc.contains(r#"<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>"#), "{doc}");
    assert!(doc.contains(r#"<a:blip r:embed="rId"#), "{doc}");
    let ct = entry_text(&out.bytes, "[Content_Types].xml");
    assert!(
        ct.contains(r#"<Default Extension="png" ContentType="image/png"/>"#),
        "{ct}"
    );
    // Later edits around and after it, in the same batch and the next.
    let out = apply_patches(
        &before,
        &ops(json!([
            doc_pic(PNG_3X2, json!({ "after_block": 0 })),
            { "op": "docx_insert_paragraph_after", "block_index": 1, "text": "Caption" },
            doc_pic(GIF_3X2, json!({ "after_block": 2 })),
            { "op": "docx_delete_paragraph", "block_index": 0, "expect_text": "" },
        ])),
    )
    .unwrap();
    let texts: Vec<String> = inspect_docx(&out.bytes)
        .unwrap()
        .blocks
        .into_iter()
        .map(|b| b.text)
        .collect();
    assert_eq!(texts, vec!["", "Caption", ""]);
    let doc = entry_text(&out.bytes, "word/document.xml");
    assert!(
        doc.contains(r#"<wp:docPr id="3" name="Picture 3"/>"#),
        "{doc}"
    );
    let next = apply_patches(
        &out.bytes,
        &ops(json!([doc_pic(JPEG_16X8, json!({ "after_block": 2 }))])),
    )
    .unwrap();
    assert!(entry_text(&next.bytes, "word/document.xml")
        .contains(r#"<wp:docPr id="5" name="Picture 5"/>"#));
    assert_eq!(next.added_parts, vec!["word/media/image3.jpg"]);
}

#[test]
fn a_strict_document_gets_strict_drawing_namespaces() {
    let parts = edit(parts_of(&blank_docx()), "word/document.xml", |s| {
        s.replace(W, "http://purl.oclc.org/ooxml/wordprocessingml/main")
    });
    let out = apply_patches(
        &zip_of(&parts),
        &ops(json!([doc_pic(PNG_3X2, json!({ "after_block": 0 }))])),
    )
    .unwrap();
    let doc = entry_text(&out.bytes, "word/document.xml");
    for ns in [
        r#"xmlns:wp="http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing""#,
        r#"xmlns:a="http://purl.oclc.org/ooxml/drawingml/main""#,
        r#"xmlns:pic="http://purl.oclc.org/ooxml/drawingml/picture""#,
        r#"xmlns:r="http://purl.oclc.org/ooxml/officeDocument/relationships""#,
    ] {
        assert!(doc.contains(ns), "{ns}: {doc}");
    }
}

#[test]
fn document_blocks_guard_the_insert() {
    let before = docx(false);
    let hash = target_hash(&before, &Target::Block { block_index: 1 }).unwrap();
    apply_patches(
        &before,
        &ops(json!([doc_pic(
            PNG_3X2,
            json!({ "after_block": 1, "expected_hash": hash })
        )])),
    )
    .unwrap();
    let (kind, why) = refusal(
        apply_patches(
            &before,
            &ops(json!([doc_pic(
                PNG_3X2,
                json!({ "after_block": 2, "expected_hash": hash })
            )])),
        )
        .unwrap_err(),
    );
    assert_eq!(kind, "precondition");
    assert!(why.starts_with("stale target:"), "{why}");
    assert_eq!(
        refusal(
            apply_patches(
                &before,
                &ops(json!([doc_pic(PNG_3X2, json!({ "after_block": 99 }))]))
            )
            .unwrap_err()
        )
        .0,
        "precondition"
    );
    assert_eq!(
        refusal(
            apply_patches(
                &before,
                &ops(json!([doc_pic(PNG_3X2, json!({ "expected_hash": hash }))]))
            )
            .unwrap_err()
        )
        .0,
        "invalid"
    );
    // A block in a locked content control.
    let parts = edit(parts_of(&blank_docx()), "word/document.xml", |s| {
        s.replace("<w:body><w:p/>", r#"<w:body><w:sdt><w:sdtPr><w:lock w:val="sdtContentLocked"/></w:sdtPr><w:sdtContent><w:p><w:r><w:t>Locked</w:t></w:r></w:p></w:sdtContent></w:sdt><w:p/>"#)
    });
    let (kind, _) = refusal(
        apply_patches(
            &zip_of(&parts),
            &ops(json!([doc_pic(PNG_3X2, json!({ "after_block": 0 }))])),
        )
        .unwrap_err(),
    );
    assert_eq!(kind, "unsupported");
}

// -- refusals ----------------------------------------------------------------

#[test]
fn only_real_png_jpeg_and_gif_images_within_bounds_are_taken() {
    let deck = pptx();
    let doc = docx(false);
    let svg = b64(br#"<svg xmlns="http://www.w3.org/2000/svg" width="3" height="2"/>"#);
    let xml = b64(br#"<?xml version="1.0"?><x/>"#);
    let webp = b64(b"RIFF\x1a\x00\x00\x00WEBPVP8 \x0e\x00\x00\x00");
    let bmp = b64(b"BM\x46\x00\x00\x00\x00\x00\x00\x00\x36\x00\x00\x00");
    let text = b64(b"hello, world");
    let short_png = b64(&png_header(3, 2)[..20]);
    let no_ihdr = b64(&png_header(3, 2)
        .iter()
        .enumerate()
        .map(|(k, b)| if k == 12 { b'X' } else { *b })
        .collect::<Vec<_>>());
    let zero_w = b64(&png_header(0, 2));
    let zero_h = b64(&png_header(2, 0));
    let too_wide = b64(&png_header(16_385, 2));
    let jpeg_no_sof = b64(b"\xFF\xD8\xFF\xE0\x00\x04\x00\x00\xFF\xD9");
    let jpeg_cut = b64(b"\xFF\xD8\xFF\xC0\x00\x11\x08");
    let gif_cut = b64(b"GIF89a\x03\x00");
    let mut big = png_header(3, 2);
    big.resize(10 * 1024 * 1024 + 1, 0);
    let big = b64(&big);
    let huge_text = "A".repeat(14 * 1024 * 1024 + 4);
    let cases: Vec<(&str, String)> = vec![
        ("svg", svg),
        ("xml", xml),
        ("webp", webp),
        ("bmp", bmp),
        ("text", text),
        ("short png", short_png),
        ("png without IHDR", no_ihdr),
        ("zero width", zero_w),
        ("zero height", zero_h),
        ("too wide", too_wide),
        ("jpeg without a frame", jpeg_no_sof),
        ("cut jpeg", jpeg_cut),
        ("cut gif", gif_cut),
        ("over 10 MiB", big),
        ("over 14 MiB of base64", huge_text),
        ("empty", String::new()),
        ("whitespace", " \n\t ".into()),
        ("bad character", format!("{}!", &PNG_3X2[..8])),
        ("data url", format!("data:image/png;base64,{PNG_3X2}")),
        ("truncated group", PNG_3X2[..PNG_3X2.len() - 2].to_string()),
        ("bad padding", format!("{PNG_3X2}==")),
    ];
    for (what, data) in &cases {
        for (bytes, op) in [
            (&deck, pic(data, json!({}))),
            (&doc, doc_pic(data, json!({}))),
        ] {
            let (kind, why) = refusal(apply_patches(bytes, &ops(json!([op]))).unwrap_err());
            assert_eq!(kind, "invalid", "{what}: {why}");
        }
    }
    let (_, why) =
        refusal(apply_patches(&deck, &ops(json!([pic(&cases[0].1, json!({}))]))).unwrap_err());
    assert!(why.contains("PNG, JPEG or GIF"), "{why}");
    // Sizes and coordinates.
    for extra in [
        json!({ "cx": 0 }),
        json!({ "cy": -1 }),
        json!({ "cx": 27_273_042_316_901_i64 }),
        json!({ "x": 27_273_042_316_901_i64 }),
        json!({ "y": -27_273_042_316_901_i64 }),
        json!({ "name": "x".repeat(256) }),
        json!({ "alt_text": "x".repeat(1025) }),
        json!({ "name": "bad\u{0}" }),
    ] {
        let (kind, why) =
            refusal(apply_patches(&deck, &ops(json!([pic(PNG_3X2, extra.clone())]))).unwrap_err());
        assert_eq!(kind, "invalid", "{extra}: {why}");
    }
    for extra in [
        json!({ "width_emu": 0 }),
        json!({ "height_emu": -3 }),
        json!({ "width_emu": 27_273_042_316_901_i64 }),
    ] {
        let (kind, why) = refusal(
            apply_patches(&doc, &ops(json!([doc_pic(PNG_3X2, extra.clone())]))).unwrap_err(),
        );
        assert_eq!(kind, "invalid", "{extra}: {why}");
    }
    // Unknown fields and the wrong kind of document.
    for bad in [
        pic(PNG_3X2, json!({ "width_emu": 5 })),
        doc_pic(PNG_3X2, json!({ "cx": 5 })),
    ] {
        assert!(serde_json::from_value::<Vec<OfficePatch>>(json!([bad])).is_err());
    }
    assert!(matches!(
        apply_patches(&doc, &ops(json!([pic(PNG_3X2, json!({}))]))).unwrap_err(),
        PatchError::KindMismatch { .. }
    ));
    // Nothing was written by a refused batch: the media count is the same.
    let err = apply_patches(
        &deck,
        &ops(json!([pic(PNG_3X2, json!({})), pic("bad!", json!({}))])),
    )
    .unwrap_err();
    assert!(
        matches!(err, PatchError::InvalidPatch { patch_index: 1, .. }),
        "{err:?}"
    );
}

#[test]
fn whitespace_in_base64_is_ignored() {
    let wrapped: String = PNG_3X2
        .as_bytes()
        .chunks(10)
        .map(|c| format!("{}\r\n ", std::str::from_utf8(c).unwrap()))
        .collect();
    let out = apply_patches(&blank_pptx(), &ops(json!([pic(&wrapped, json!({}))]))).unwrap();
    assert_eq!(
        part_bytes(&out.bytes, "ppt/media/image1.png"),
        unb64(PNG_3X2)
    );
}

// -- Step 4 fix round ----------------------------------------------------------

const IMAGE_TYPE: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image";

/// A relationship of Microsoft's own namespace, put first.
fn ms_rel_first(s: &str) -> String {
    s.replacen(
        "<Relationship ",
        r#"<Relationship Id="rId90" Type="http://schemas.microsoft.com/office/2007/relationships/media" Target="https://example.com/v.mp4" TargetMode="External"/><Relationship Id="rId91" Type="http://schemas.microsoft.com/office/2018/10/relationships/comments" Target="https://example.com/c" TargetMode="External"/><Relationship "#,
        1,
    )
}

#[test]
fn a_microsoft_relationship_first_does_not_set_the_image_type() {
    let parts = edit(
        parts_of(&pptx()),
        "ppt/slides/_rels/slide1.xml.rels",
        ms_rel_first,
    );
    let out = apply_patches(&zip_of(&parts), &ops(json!([pic(PNG_3X2, json!({}))]))).unwrap();
    let rels = entry_text(&out.bytes, "ppt/slides/_rels/slide1.xml.rels");
    assert!(
        rels.contains(&format!(
            r#"Type="{IMAGE_TYPE}" Target="../media/image2.png""#
        )),
        "{rels}"
    );
    let parts = edit(
        parts_of(&blank_docx()),
        "word/_rels/document.xml.rels",
        ms_rel_first,
    );
    let out = apply_patches(
        &zip_of(&parts),
        &ops(json!([doc_pic(PNG_3X2, json!({ "after_block": 0 }))])),
    )
    .unwrap();
    let rels = entry_text(&out.bytes, "word/_rels/document.xml.rels");
    assert!(
        rels.contains(&format!(r#"Type="{IMAGE_TYPE}" Target="media/image1.png""#)),
        "{rels}"
    );
    assert!(
        !rels.contains("microsoft.com/office/2007/relationships/image"),
        "{rels}"
    );
}

#[test]
fn drawing_ids_in_headers_are_never_reused() {
    let header = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="{W}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:p><w:r><w:drawing><wp:inline><wp:docPr id="1" name="Logo"/><pic:cNvPr id="4" name="Logo"/></wp:inline></w:drawing></w:r></w:p></w:hdr>"#
    );
    let parts = edit(
        parts_of(&blank_docx()),
        "word/_rels/document.xml.rels",
        |s| {
            s.replace(
            "</Relationships>",
            r#"<Relationship Id="rId77" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/></Relationships>"#,
        )
        },
    );
    let parts = edit(parts, "[Content_Types].xml", |s| {
        s.replace(
            "</Types>",
            r#"<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/></Types>"#,
        )
    })
    .into_iter()
    .chain([("word/header1.xml".to_string(), header.into_bytes())])
    .collect::<Vec<_>>();
    let out = apply_patches(
        &zip_of(&parts),
        &ops(json!([doc_pic(PNG_3X2, json!({ "after_block": 0 }))])),
    )
    .unwrap();
    let doc = entry_text(&out.bytes, "word/document.xml");
    assert!(
        doc.contains(r#"<wp:docPr id="5" name="Picture 5"/>"#),
        "{doc}"
    );
    assert!(
        doc.contains(r#"<pic:cNvPr id="6" name="Picture 5"/>"#),
        "{doc}"
    );
}
